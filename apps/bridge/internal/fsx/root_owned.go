package fsx

import (
	"fmt"
	"io/fs"
	"path/filepath"

	"golang.org/x/sys/unix"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// RequireRootOwnedTree refuses, with an error wrapping validate.ErrForbidden,
// a directory the root bridge is about to execute from or hand to
// `docker compose` unless only root can change what is in it (finding A-BR-2).
//
// Every ancestor of dir up to "/" and every entry under dir (walked without
// following symlinks) is checked with Lstat and must be owned by uid 0, carry
// no group or world write bit (mode & 0o022 == 0) and not be a symlink. A
// writable ancestor would let its owner swap the whole tree; a writable entry
// anywhere below dir matters because compose files `extends` siblings the
// bridge never parses. dir must be absolute and exist. The error names the
// first offending path, checked from "/" down to dir, then dir's tree in
// lexical order.
func RequireRootOwnedTree(dir string) error {
	return requireOwnedTree(dir, string(filepath.Separator), 0)
}

// requireOwnedTree is RequireRootOwnedTree with the walk boundary and the
// trusted owner injected so tests can run without root: the ancestors of dir
// are checked up to and including top, and every path must be owned by
// trustedUID. dir must be top or below it.
func requireOwnedTree(dir, top string, trustedUID uint32) error {
	if !filepath.IsAbs(dir) {
		return fmt.Errorf("%w: %q must be an absolute path", validate.ErrForbidden, dir)
	}
	dir, top = filepath.Clean(dir), filepath.Clean(top)
	if _, below := relBelow(top, dir); !below && dir != top {
		return fmt.Errorf("%w: %q is not inside %q", validate.ErrForbidden, dir, top)
	}
	// The ancestors strictly above dir, deepest first; the walk below checks
	// dir itself (and reports a missing dir through walkErr).
	var ancestors []string
	for cur := dir; cur != top; {
		cur = filepath.Dir(cur)
		ancestors = append(ancestors, cur)
	}
	for i := len(ancestors) - 1; i >= 0; i-- {
		if err := requireOwnedPath(ancestors[i], trustedUID); err != nil {
			return err
		}
	}
	return filepath.WalkDir(dir, func(path string, _ fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return fmt.Errorf("%w: %s: %v", validate.ErrForbidden, path, walkErr)
		}
		return requireOwnedPath(path, trustedUID)
	})
}

// requireOwnedPath Lstats path (never following a symlink) and requires that
// it is not a symlink, is owned by trustedUID and is not writable by group or
// others.
func requireOwnedPath(path string, trustedUID uint32) error {
	var st unix.Stat_t
	if err := unix.Lstat(path, &st); err != nil {
		return fmt.Errorf("%w: %s: %v", validate.ErrForbidden, path, err)
	}
	if st.Mode&unix.S_IFMT == unix.S_IFLNK {
		return fmt.Errorf("%w: %s: is a symlink", validate.ErrForbidden, path)
	}
	if st.Uid != trustedUID {
		return fmt.Errorf("%w: %s: owned by uid %d, want %d", validate.ErrForbidden, path, st.Uid, trustedUID)
	}
	if perm := st.Mode & 0o777; perm&0o022 != 0 {
		return fmt.Errorf("%w: %s: writable by group or others (mode %04o)", validate.ErrForbidden, path, perm)
	}
	return nil
}
