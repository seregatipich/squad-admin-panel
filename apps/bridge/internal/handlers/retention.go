package handlers

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

const (
	squadLogRetentionDays       = 10
	squadLogRetentionErrorLimit = 20
)

type squadLogRetentionSweepError struct {
	ServerID string `json:"server_id,omitempty"`
	File     string `json:"file,omitempty"`
	Error    string `json:"error"`
}

type squadLogRetentionSweepResult struct {
	RetentionDays  int                           `json:"retention_days"`
	Cutoff         string                        `json:"cutoff"`
	ServersScanned int                           `json:"servers_scanned"`
	LogDirsScanned int                           `json:"log_dirs_scanned"`
	FilesScanned   int                           `json:"files_scanned"`
	DeletedCount   int                           `json:"deleted_count"`
	DeletedBytes   int64                         `json:"deleted_bytes"`
	ArchivedCount  int                           `json:"archived_count"`
	ArchivedBytes  int64                         `json:"archived_bytes"`
	ErrorCount     int                           `json:"error_count"`
	Errors         []squadLogRetentionSweepError `json:"errors"`
}

// squadLogRetentionSweepParams carries the LOG-3 (#51) archive-enabled server
// set. The caller (worker-log-ingest) never controls filesystem paths — the
// swept root and the archive staging root are both owned by the bridge —
// so only server IDs are accepted. DisallowUnknownFields keeps rejecting a
// caller-supplied `path` (or any other key) as an invalid argument.
type squadLogRetentionSweepParams struct {
	ArchiveServerIDs []string `json:"archive_server_ids"`
}

func (d *Dispatcher) squadLogRetentionSweep(req *rpc.Request) rpc.Response {
	var p squadLogRetentionSweepParams
	if !emptyJSONParams(req.Params) {
		dec := json.NewDecoder(bytes.NewReader(req.Params))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&p); err != nil {
			return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, err.Error())
		}
	}

	archiveSet := make(map[string]struct{}, len(p.ArchiveServerIDs))
	for _, id := range p.ArchiveServerIDs {
		if err := validate.ServerUUID(id); err != nil {
			return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, "invalid archive_server_ids entry: "+id)
		}
		archiveSet[id] = struct{}{}
	}

	savedRoot := d.panelSavedRoot
	if savedRoot == "" {
		savedRoot = validate.PanelSavedRoot
	}
	backupDumpRoot := d.backupDumpRoot
	if backupDumpRoot == "" {
		backupDumpRoot = os.Getenv("PANEL_BACKUP_DUMP_ROOT")
	}
	now := time.Now().UTC()
	if d.nowFn != nil {
		now = d.nowFn().UTC()
	}

	result := runSquadLogRetentionSweep(savedRoot, now, squadLogRetentionDays, archiveSet, backupDumpRoot)
	body, _ := json.Marshal(result)
	return rpc.NewSuccessResponse(req.ID, body)
}

func emptyJSONParams(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) || bytes.Equal(trimmed, []byte("{}"))
}

func runSquadLogRetentionSweep(savedRoot string, now time.Time, retentionDays int, archiveSet map[string]struct{}, backupDumpRoot string) squadLogRetentionSweepResult {
	retention := time.Duration(retentionDays) * 24 * time.Hour
	cutoff := now.Add(-retention)
	result := squadLogRetentionSweepResult{
		RetentionDays: retentionDays,
		Cutoff:        cutoff.Format(time.RFC3339),
		Errors:        []squadLogRetentionSweepError{},
	}

	serverEntries, err := os.ReadDir(savedRoot)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return result
		}
		result.addRetentionError("", "", fmt.Errorf("read saved root failed: %w", err))
		return result
	}

	for _, serverEntry := range serverEntries {
		if !serverEntry.IsDir() || validate.ServerUUID(serverEntry.Name()) != nil {
			continue
		}
		serverID := serverEntry.Name()
		_, archiveEnabled := archiveSet[serverID]
		result.ServersScanned++
		result.sweepServerLogs(filepath.Join(savedRoot, serverID), serverID, now, retention, archiveEnabled, backupDumpRoot)
	}

	return result
}

// squadLogsRel is a server's Logs directory relative to its saved/{uuid} dir.
var squadLogsRel = validate.SquadLogsDirName

// sweepServerLogs applies retention to one server's Logs directory. Every path
// is resolved inside serverDir (saved/{uuid}) through an os.Root: the game
// container can write anywhere below it, so a Logs directory or file replaced by a
// symlink out of that tree is reported as an error instead of letting the
// root-owned sweep delete or archive host files elsewhere.
func (r *squadLogRetentionSweepResult) sweepServerLogs(serverDir, serverID string, now time.Time, retention time.Duration, archiveEnabled bool, backupDumpRoot string) {
	serverRoot, err := os.OpenRoot(serverDir)
	if err != nil {
		r.addRetentionError(serverID, "", fmt.Errorf("open server dir failed: %w", err))
		return
	}
	defer serverRoot.Close()
	logsDir, err := serverRoot.Open(squadLogsRel)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return
		}
		r.addRetentionError(serverID, "", fmt.Errorf("read logs dir failed: %w", err))
		return
	}
	logEntries, err := logsDir.ReadDir(-1)
	_ = logsDir.Close()
	if err != nil {
		r.addRetentionError(serverID, "", fmt.Errorf("read logs dir failed: %w", err))
		return
	}
	r.LogDirsScanned++

	for _, logEntry := range logEntries {
		logRel := filepath.Join(squadLogsRel, logEntry.Name())
		info, err := serverRoot.Lstat(logRel)
		if err != nil {
			r.addRetentionError(serverID, logEntry.Name(), fmt.Errorf("stat log file failed: %w", err))
			continue
		}
		if !info.Mode().IsRegular() {
			continue
		}
		r.FilesScanned++
		if !isRotatedSquadGameLog(logEntry.Name()) {
			continue
		}
		if !info.ModTime().Add(retention).Before(now) {
			continue
		}
		// LOG-3 (#51): for a flagged server, copy the expiring file into the
		// restic backup staging tree BEFORE deleting it. A copy failure must
		// leave the file in place (Rule 7 safety) — never delete unarchived.
		if archiveEnabled {
			if err := archiveExpiringLog(backupDumpRoot, serverID, serverRoot, logRel); err != nil {
				r.addRetentionError(serverID, logEntry.Name(), fmt.Errorf("archive log file failed: %w", err))
				continue
			}
			r.ArchivedCount++
			r.ArchivedBytes += info.Size()
		}
		if err := serverRoot.Remove(logRel); err != nil {
			r.addRetentionError(serverID, logEntry.Name(), fmt.Errorf("delete log file failed: %w", err))
			continue
		}
		r.DeletedCount++
		r.DeletedBytes += info.Size()
	}
}

func isRotatedSquadGameLog(name string) bool {
	return name != "SquadGame.log" && strings.HasPrefix(name, "SquadGame") && strings.HasSuffix(name, ".log")
}

// archiveExpiringLog copies a single expiring rotated log into the restic
// backup staging tree at <backupDumpRoot>/log-archive/<serverID>/<name> before
// the retention sweep deletes it (LOG-3, #51). serverID is a validated UUID and
// the name is a validated rotated-log filename, so neither can escape the
// staging root; the source logRel is opened inside serverRoot and must be a
// regular file. The copy is staged to a sibling temp file and renamed into place so a
// snapshot never observes a half-written archive. Returns an error (leaving the
// source untouched) when the staging root is unconfigured or the copy fails —
// the caller then skips the delete.
func archiveExpiringLog(backupDumpRoot, serverID string, serverRoot *os.Root, logRel string) error {
	if backupDumpRoot == "" {
		return fmt.Errorf("backup dump root not configured")
	}
	name := filepath.Base(logRel)
	destDir := filepath.Join(backupDumpRoot, "log-archive", serverID)
	if err := os.MkdirAll(destDir, 0o750); err != nil {
		return fmt.Errorf("create staging dir failed: %w", err)
	}

	src, _, err := openRegularInRoot(serverRoot, logRel)
	if err != nil {
		return fmt.Errorf("open source failed: %w", err)
	}
	defer src.Close()

	tmp, err := os.CreateTemp(destDir, name+".*.tmp")
	if err != nil {
		return fmt.Errorf("create staging temp failed: %w", err)
	}
	tmpPath := tmp.Name()
	if _, err := io.Copy(tmp, src); err != nil {
		tmp.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("copy failed: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("sync failed: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close staging temp failed: %w", err)
	}
	if err := os.Rename(tmpPath, filepath.Join(destDir, name)); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("rename staging temp failed: %w", err)
	}
	return nil
}

// isSquadGameLog matches the live SquadGame.log and every rotated SquadGame*.log
// sibling — the set of files browsable/downloadable through the panel.
func isSquadGameLog(name string) bool {
	return strings.HasPrefix(name, "SquadGame") && strings.HasSuffix(name, ".log")
}

func (r *squadLogRetentionSweepResult) addRetentionError(serverID string, file string, err error) {
	r.ErrorCount++
	if len(r.Errors) >= squadLogRetentionErrorLimit {
		return
	}
	r.Errors = append(r.Errors, squadLogRetentionSweepError{
		ServerID: serverID,
		File:     file,
		Error:    retentionErrorMessage(err),
	})
}

func retentionErrorMessage(err error) string {
	var pathErr *os.PathError
	if errors.As(err, &pathErr) {
		return pathErr.Err.Error()
	}
	return err.Error()
}
