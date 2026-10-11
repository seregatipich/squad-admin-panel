package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/fsx"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/rpc"
	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// --- filesystem ---

type fileReadParams struct {
	Path string `json:"path"`
}

func (d *Dispatcher) fileRead(req *rpc.Request) rpc.Response {
	var p fileReadParams
	if err := json.Unmarshal(req.Params, &p); err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, err.Error())
	}
	f, st, err := openReadableFile(p.Path)
	if err != nil {
		return readableOpenErrorResponse(req.ID, err)
	}
	defer f.Close()
	if st.Size() > fsx.MaxReadBytes {
		return rpc.NewErrorResponse(req.ID, rpc.CodeForbidden,
			fmt.Sprintf("%s: %q exceeds %d-byte cap", validate.ErrForbidden, p.Path, fsx.MaxReadBytes))
	}
	b, err := io.ReadAll(io.LimitReader(f, fsx.MaxReadBytes))
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, err.Error())
	}
	body, _ := json.Marshal(map[string]string{"content": string(b)})
	return rpc.NewSuccessResponse(req.ID, body)
}

const (
	// fileReadStreamDefaultChunkBytes is the read size used when the caller does
	// not pin chunk_size. 1 MiB keeps every emitted frame far below rpc.MaxFrame
	// (16 MiB) even after base64 expansion (~1.33 MiB), so an arbitrarily large
	// file (e.g. a 500 MB Squad log) is streamed frame-by-frame and is never
	// held whole in memory — the constraint that rules out plain file_read.
	fileReadStreamDefaultChunkBytes int64 = 1 << 20
	// fileReadStreamMaxChunkBytes bounds a caller-supplied chunk_size so the
	// base64-expanded frame still fits under rpc.MaxFrame with envelope room.
	fileReadStreamMaxChunkBytes int64 = 8 << 20
)

type fileReadStreamParams struct {
	Path      string `json:"path"`
	ChunkSize int64  `json:"chunk_size,omitempty"`
}

// fileReadStream streams a readable file back to the caller as an ordered
// sequence of stdout StreamFrames, each carrying a base64-encoded chunk. The
// file is read chunk_size bytes at a time and never buffered in full, so it
// satisfies the "500 MB download must not be held in memory" requirement.
// Modeled on containerLogsFollow (the existing streaming handler): the terminal
// Response reports how many bytes were streamed. The stream stops with an
// error as soon as ctx is cancelled (the client connection went away).
func (d *Dispatcher) fileReadStream(ctx context.Context, req *rpc.Request, onStream func(rpc.StreamFrame)) rpc.Response {
	var p fileReadStreamParams
	if err := json.Unmarshal(req.Params, &p); err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, err.Error())
	}
	chunkSize := p.ChunkSize
	if chunkSize <= 0 {
		chunkSize = fileReadStreamDefaultChunkBytes
	} else if chunkSize > fileReadStreamMaxChunkBytes {
		chunkSize = fileReadStreamMaxChunkBytes
	}
	f, _, err := openReadableFile(p.Path)
	if err != nil {
		return readableOpenErrorResponse(req.ID, err)
	}
	defer f.Close()

	buf := make([]byte, chunkSize)
	var sent int64
	for {
		if err := ctx.Err(); err != nil {
			return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, "stream cancelled: "+err.Error())
		}
		n, readErr := f.Read(buf)
		if n > 0 {
			encoded, _ := json.Marshal(base64.StdEncoding.EncodeToString(buf[:n]))
			onStream(rpc.StreamFrame{ID: req.ID, Stream: "stdout", Data: encoded})
			sent += int64(n)
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, readErr.Error())
		}
	}
	body, _ := json.Marshal(map[string]int64{"bytes_sent": sent})
	return rpc.NewSuccessResponse(req.ID, body)
}

// fileAtomicWriteParams is the file_atomic_write payload. Mode is optional;
// 0 selects validate.DefaultWritableFileMode and any other value must be in
// validate.WritableFileMode's allowlist.
type fileAtomicWriteParams struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	Mode    uint32 `json:"mode,omitempty"`
}

func (d *Dispatcher) fileAtomicWrite(req *rpc.Request) rpc.Response {
	var p fileAtomicWriteParams
	if err := json.Unmarshal(req.Params, &p); err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, err.Error())
	}
	if err := validateWritablePath(p.Path); err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeForbidden, err.Error())
	}
	mode, err := validate.WritableFileMode(p.Mode)
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeForbidden, err.Error())
	}
	if err := fsx.AtomicWrite(p.Path, []byte(p.Content), mode); err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, err.Error())
	}
	body, _ := json.Marshal(map[string]string{"status": "written"})
	return rpc.NewSuccessResponse(req.ID, body)
}

type directoryDeleteParams struct {
	Path string `json:"path"`
}

func (d *Dispatcher) directoryDelete(req *rpc.Request) rpc.Response {
	var p directoryDeleteParams
	if err := json.Unmarshal(req.Params, &p); err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, err.Error())
	}
	cleaned, err := validateDeletableDir(p.Path)
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeForbidden, err.Error())
	}
	if _, statErr := os.Stat(cleaned); errors.Is(statErr, fs.ErrNotExist) {
		body, _ := json.Marshal(map[string]bool{"removed": false})
		return rpc.NewSuccessResponse(req.ID, body)
	}
	if err := os.RemoveAll(cleaned); err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, err.Error())
	}
	body, _ := json.Marshal(map[string]bool{"removed": true})
	return rpc.NewSuccessResponse(req.ID, body)
}

// validateDeletableDir accepts only a {uuid} directory directly under one of
// the panelDirRoots roots, bounding what directory_delete can remove as root.
func validateDeletableDir(p string) (string, error) {
	if cleaned, err := validate.PanelServerRoot(p, panelDirRoots.Configs, "configs"); err == nil {
		return cleaned, nil
	}
	if cleaned, err := validate.PanelServerRoot(p, panelDirRoots.Saved, "saved"); err == nil {
		return cleaned, nil
	}
	// Sidecar config dirs hold the rendered config.json with the server's
	// plaintext RCON password, so deleting a server must be able to remove them.
	if cleaned, err := validate.PanelServerRoot(p, panelDirRoots.Sidecars, "rnsquadjs sidecar"); err == nil {
		return cleaned, nil
	}
	return "", fmt.Errorf("%w: directory_delete only allows {uuid} dirs under %s, %s or %s", validate.ErrForbidden, panelDirRoots.Configs, panelDirRoots.Saved, panelDirRoots.Sidecars)
}

// panelDirListing names the roots list_panel_dirs enumerates.
type panelDirListing struct {
	Configs  string
	Saved    string
	Sidecars string
}

// panelDirRoots is the fixed set of allowlisted panel roots that
// list_panel_dirs reads and directory_delete confines deletions to. It is an
// unexported variable only so tests (see useTempPanelDirRoots) can point it at
// a temporary directory: no production code assigns it, and callers of the
// RPCs, the environment and the configuration can never influence it.
var panelDirRoots = panelDirListing{
	Configs:  validate.PanelConfigsRoot,
	Saved:    validate.PanelSavedRoot,
	Sidecars: validate.PanelSocketRoot,
}

// listPanelDirs returns the immediate child directory names of the two
// allowlisted panel roots ("configs", "saved") and of the RNSquadJS sidecar
// config root ("sidecars", each holding a plaintext RCON password).
// Read-only, no path traversal — callers cannot pass a path. Used by the API
// to detect orphan directories whose UUID is no longer present in the DB.
func (d *Dispatcher) listPanelDirs(req *rpc.Request) rpc.Response {
	configs, err := readImmediateDirs(panelDirRoots.Configs)
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, "configs: "+err.Error())
	}
	saved, err := readImmediateDirs(panelDirRoots.Saved)
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, "saved: "+err.Error())
	}
	sidecars, err := readImmediateDirs(panelDirRoots.Sidecars)
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, "sidecars: "+err.Error())
	}
	body, _ := json.Marshal(map[string][]string{"configs": configs, "saved": saved, "sidecars": sidecars})
	return rpc.NewSuccessResponse(req.ID, body)
}

type squadLogListParams struct {
	Path string `json:"path"`
}

type squadLogFile struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Mtime  string `json:"mtime"`
	IsLive bool   `json:"is_live"`
}

// squadLogList returns the SquadGame*.log files in the caller-supplied Logs
// directory (validated read-only under the panel roots and resolved inside
// its trust root, see readableTrustRoot), each with its size,
// RFC3339 mtime, and an is_live flag set on the active SquadGame.log. The API
// builds the path as <saved>/<uuid>/Logs (the game container's Saved/Logs, #100); a missing directory
// yields an empty list rather than an error, mirroring readImmediateDirs.
func (d *Dispatcher) squadLogList(req *rpc.Request) rpc.Response {
	var p squadLogListParams
	if err := json.Unmarshal(req.Params, &p); err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeInvalidArgs, err.Error())
	}
	root, rel, err := openReadableRoot(p.Path)
	if err != nil {
		return readableOpenErrorResponse(req.ID, err)
	}
	defer root.Close()
	dir, err := root.Open(rel)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			body, _ := json.Marshal(map[string][]squadLogFile{"files": {}})
			return rpc.NewSuccessResponse(req.ID, body)
		}
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, err.Error())
	}
	entries, err := dir.ReadDir(-1)
	_ = dir.Close()
	if err != nil {
		return rpc.NewErrorResponse(req.ID, rpc.CodeRuntimeError, err.Error())
	}
	files := make([]squadLogFile, 0, len(entries))
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !isSquadGameLog(entry.Name()) {
			continue
		}
		info, err := root.Lstat(filepath.Join(rel, entry.Name()))
		if err != nil {
			continue
		}
		files = append(files, squadLogFile{
			Name:   entry.Name(),
			Size:   info.Size(),
			Mtime:  info.ModTime().UTC().Format(time.RFC3339),
			IsLive: entry.Name() == "SquadGame.log",
		})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Name < files[j].Name })
	body, _ := json.Marshal(map[string][]squadLogFile{"files": files})
	return rpc.NewSuccessResponse(req.ID, body)
}

func readImmediateDirs(root string) ([]string, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return []string{}, nil
		}
		return nil, err
	}
	out := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		out = append(out, e.Name())
	}
	return out, nil
}

// readableTrustRoot maps a path on the readable allowlist to the directory its
// resolution must stay inside, plus the path relative to that directory.
// Accepted: any config file under /var/lib/squad-panel/configs/{uuid}/ServerConfig/,
// any file under /var/lib/squad-panel/saved/{uuid}/ (Squad logs etc.), and
// read-only access to the squad-depot volume's on-disk location so the install
// flow can seed a new server's configs from depot defaults. The depot root is
// configurable via PANEL_DEPOT_HOST_PATH (see fsx.DepotHostPath); for
// bind-mounted squad-depot volumes Docker does NOT populate the
// /var/lib/docker/volumes/squad-depot/_data stub, so the operator must set the
// env var to the bind-mount source directly. Readers must open through
// openReadableRoot / openReadableFile so the path is resolved inside its trust
// root.
// configs/{uuid} and saved/{uuid} are
// scoped per server: configs/{uuid}/ServerConfig and saved/{uuid} are
// bind-mounted read-write into the game container, so anything inside may be
// a planted symlink, while the {uuid} directory itself (a mount source or its
// parent) cannot be replaced from the container. The depot and the
// first-owner sentinel are rooted at their own directories.
func readableTrustRoot(p string) (root, rel string, err error) {
	if cleaned, err := validate.PanelConfigFilePath(p); err == nil {
		root, rel := serverScopedRoot(validate.PanelConfigsRoot, cleaned)
		return root, rel, nil
	}
	if cleaned, err := validate.PanelSavedPath(p); err == nil {
		root, rel := serverScopedRoot(validate.PanelSavedRoot, cleaned)
		return root, rel, nil
	}
	depot := fsx.DepotHostPath()
	if cleaned, err := validate.Path(p, depot); err == nil {
		rel, _ := filepath.Rel(depot, cleaned)
		return depot, rel, nil
	}
	if cleaned, err := validate.PanelSentinelPath(p); err == nil {
		return filepath.Dir(cleaned), filepath.Base(cleaned), nil
	}
	return "", "", fmt.Errorf("%w: path %q not in readable allowlist", validate.ErrForbidden, p)
}

// serverScopedRoot splits a validated <base>/{uuid}/... path into the
// <base>/{uuid} directory and the remainder relative to it ("." for the
// directory itself).
func serverScopedRoot(base, cleaned string) (root, rel string) {
	relToBase, _ := filepath.Rel(base, cleaned)
	serverID, rest, _ := strings.Cut(relToBase, string(filepath.Separator))
	if rest == "" {
		rest = "."
	}
	return filepath.Join(base, serverID), rest
}

// openReadableRoot validates p against the readable allowlist and opens its
// trust root. Resolving the returned relative path through the os.Root cannot
// leave that directory, even via symlinks or "..". The caller closes the root.
func openReadableRoot(p string) (*os.Root, string, error) {
	rootDir, rel, err := readableTrustRoot(p)
	if err != nil {
		return nil, "", err
	}
	root, err := os.OpenRoot(rootDir)
	if err != nil {
		return nil, "", err
	}
	return root, rel, nil
}

// errReadableIsDirectory reports that a file read targeted a directory.
var errReadableIsDirectory = errors.New("path is a directory")

// openReadableFile opens p for reading inside its trust root (see
// openReadableRoot) and requires a regular file.
func openReadableFile(p string) (*os.File, fs.FileInfo, error) {
	root, rel, err := openReadableRoot(p)
	if err != nil {
		return nil, nil, err
	}
	defer root.Close()
	return openRegularInRoot(root, rel)
}

// openRegularInRoot opens rel inside root and returns it only when it is a
// regular file. O_NONBLOCK keeps open(2) from hanging on a FIFO planted in an
// untrusted directory; FIFOs, sockets and devices (e.g. an endless /dev/zero)
// are then refused with validate.ErrForbidden, directories with
// errReadableIsDirectory.
func openRegularInRoot(root *os.Root, rel string) (*os.File, fs.FileInfo, error) {
	f, err := root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, err
	}
	if st.IsDir() {
		_ = f.Close()
		return nil, nil, errReadableIsDirectory
	}
	if !st.Mode().IsRegular() {
		_ = f.Close()
		return nil, nil, fmt.Errorf("%w: %q is not a regular file", validate.ErrForbidden, rel)
	}
	return f, st, nil
}

// readableOpenErrorResponse maps an openReadableRoot/openReadableFile error to
// its RPC error code; a missing file or directory is not_found.
func readableOpenErrorResponse(id string, err error) rpc.Response {
	switch {
	case errors.Is(err, validate.ErrForbidden):
		return rpc.NewErrorResponse(id, rpc.CodeForbidden, err.Error())
	case errors.Is(err, fs.ErrNotExist):
		return rpc.NewErrorResponse(id, rpc.CodeNotFound, err.Error())
	case errors.Is(err, errReadableIsDirectory):
		return rpc.NewErrorResponse(id, rpc.CodeInvalidArgs, err.Error())
	default:
		return rpc.NewErrorResponse(id, rpc.CodeRuntimeError, err.Error())
	}
}

func validateWritablePath(p string) error {
	if _, err := validate.PanelConfigFilePath(p); err == nil {
		return nil
	}
	if _, err := validate.PanelSentinelPath(p); err == nil {
		return nil
	}
	return fmt.Errorf("%w: path %q not in writable allowlist", validate.ErrForbidden, p)
}
