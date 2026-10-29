package fsx

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/seregatipich/squad-admin-panel/apps/bridge/internal/validate"
)

// ownedTree builds top/deploy/{infrastructure/operations/restore.sh,.env} with
// modes that pass the writability check (dirs 0755, files 0644) and returns
// top and the deploy dir. Modes are set explicitly because t.TempDir and the
// umask would otherwise leave them group-writable.
func ownedTree(t *testing.T) (top, deploy string) {
	t.Helper()
	top = t.TempDir()
	deploy = filepath.Join(top, "deploy")
	ops := filepath.Join(deploy, "infrastructure", "operations")
	if err := os.MkdirAll(ops, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{filepath.Join(ops, "restore.sh"), filepath.Join(deploy, ".env")} {
		if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{top, deploy, filepath.Join(deploy, "infrastructure"), ops} {
		if err := os.Chmod(p, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{filepath.Join(ops, "restore.sh"), filepath.Join(deploy, ".env")} {
		if err := os.Chmod(p, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return top, deploy
}

func testUID() uint32 { return uint32(os.Getuid()) }

func requireForbiddenNaming(t *testing.T, err error, path, reason string) {
	t.Helper()
	if !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
	if !strings.Contains(err.Error(), path) || !strings.Contains(err.Error(), reason) {
		t.Fatalf("error %q must name %q and the reason %q", err, path, reason)
	}
}

func TestRequireOwnedTreeAcceptsTrustedTree(t *testing.T) {
	top, deploy := ownedTree(t)
	if err := requireOwnedTree(deploy, top, testUID()); err != nil {
		t.Fatalf("a tree owned by the trusted uid must pass, got %v", err)
	}
}

func TestRequireOwnedTreeRefusesUntrustedOwnerNamingFirstPath(t *testing.T) {
	top, deploy := ownedTree(t)
	err := requireOwnedTree(deploy, top, testUID()+1)
	requireForbiddenNaming(t, err, top+":", "owned by uid")
}

func TestRequireOwnedTreeRefusesGroupWritableFile(t *testing.T) {
	top, deploy := ownedTree(t)
	file := filepath.Join(deploy, "infrastructure", "operations", "restore.sh")
	if err := os.Chmod(file, 0o664); err != nil {
		t.Fatal(err)
	}
	requireForbiddenNaming(t, requireOwnedTree(deploy, top, testUID()), file, "writable by group or others")
}

func TestRequireOwnedTreeRefusesWorldWritableFile(t *testing.T) {
	top, deploy := ownedTree(t)
	file := filepath.Join(deploy, ".env")
	if err := os.Chmod(file, 0o646); err != nil {
		t.Fatal(err)
	}
	requireForbiddenNaming(t, requireOwnedTree(deploy, top, testUID()), file, "writable by group or others")
}

func TestRequireOwnedTreeRefusesGroupWritableAncestor(t *testing.T) {
	top, deploy := ownedTree(t)
	if err := os.Chmod(top, 0o775); err != nil {
		t.Fatal(err)
	}
	requireForbiddenNaming(t, requireOwnedTree(deploy, top, testUID()), top+":", "writable by group or others")
}

func TestRequireOwnedTreeRefusesSymlinkInTree(t *testing.T) {
	top, deploy := ownedTree(t)
	link := filepath.Join(deploy, "infrastructure", "compose.yml")
	if err := os.Symlink("/etc/hostname", link); err != nil {
		t.Fatal(err)
	}
	requireForbiddenNaming(t, requireOwnedTree(deploy, top, testUID()), link, "symlink")
}

func TestRequireOwnedTreeRefusesSymlinkedDir(t *testing.T) {
	top, deploy := ownedTree(t)
	link := filepath.Join(top, "deploy-link")
	if err := os.Symlink(deploy, link); err != nil {
		t.Fatal(err)
	}
	requireForbiddenNaming(t, requireOwnedTree(link, top, testUID()), link, "symlink")
}

func TestRequireOwnedTreeRefusesSymlinkInAncestors(t *testing.T) {
	top, deploy := ownedTree(t)
	link := filepath.Join(top, "deploy-link")
	if err := os.Symlink(deploy, link); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(link, "infrastructure")
	requireForbiddenNaming(t, requireOwnedTree(dir, top, testUID()), link, "symlink")
}

func TestRequireOwnedTreeRefusesMissingDir(t *testing.T) {
	top, deploy := ownedTree(t)
	missing := filepath.Join(deploy, "absent")
	requireForbiddenNaming(t, requireOwnedTree(missing, top, testUID()), missing, "no such file")
}

func TestRequireOwnedTreeRefusesMissingAncestor(t *testing.T) {
	top, deploy := ownedTree(t)
	missing := filepath.Join(deploy, "absent")
	requireForbiddenNaming(t, requireOwnedTree(filepath.Join(missing, "child"), top, testUID()), missing, "no such file")
}

func TestRequireOwnedTreeRefusesDirOutsideTop(t *testing.T) {
	top, _ := ownedTree(t)
	other := t.TempDir()
	if err := requireOwnedTree(other, top, testUID()); !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("a dir outside the walk boundary must be refused, got %v", err)
	}
}

// The production entry point trusts uid 0 only and walks up to "/", so a
// tree in a test temp dir is refused: it is owned by the non-root test user
// and sits below the world-writable /tmp.
func TestRequireRootOwnedTreeRefusesTestTempTree(t *testing.T) {
	_, deploy := ownedTree(t)
	if err := RequireRootOwnedTree(deploy); !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
}

func TestRequireRootOwnedTreeRefusesRelativeDir(t *testing.T) {
	if err := RequireRootOwnedTree("relative/deploy"); !errors.Is(err, validate.ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
}

// A directory the walk cannot list hides its entries from the check, so it is
// refused. A root with CAP_DAC_OVERRIDE lists even a 0000 directory; there
// nothing is hidden and the tree must pass instead.
func TestRequireOwnedTreeRefusesUnlistableSubdir(t *testing.T) {
	top, deploy := ownedTree(t)
	sealed := filepath.Join(deploy, "sealed")
	if err := os.Mkdir(sealed, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(sealed, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(sealed, 0o755) })
	err := requireOwnedTree(deploy, top, testUID())
	if _, listErr := os.ReadDir(sealed); listErr == nil {
		if err != nil {
			t.Fatalf("a listable tree must pass, got %v", err)
		}
		return
	}
	requireForbiddenNaming(t, err, sealed, "permission denied")
}
