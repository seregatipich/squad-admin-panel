package validate

import (
	"errors"
	"testing"
)

func TestPanelSentinelPath(t *testing.T) {
	cases := []struct {
		name    string
		path    string
		wantErr bool
	}{
		{"happy", "/var/lib/squad-panel/.first-owner-claimed", false},
		{"escape attempt", "/var/lib/squad-panel/../../etc/passwd", true},
		{"unrelated file in same dir", "/var/lib/squad-panel/something-else", true},
		{"non-absolute", ".first-owner-claimed", true},
		{"under panel root but different name", "/var/lib/squad-panel/.first-owner-claim", true},
		{"empty", "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := PanelSentinelPath(tc.path)
			if tc.wantErr && err == nil {
				t.Fatalf("expected error, got nil")
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

func TestPathRejectsRelative(t *testing.T) {
	_, err := Path("relative/path", PanelDataRoot)
	if !errors.Is(err, ErrForbidden) {
		t.Errorf("expected ErrForbidden for relative, got %v", err)
	}
}

func TestPathRejectsTraversal(t *testing.T) {
	_, err := Path("/var/lib/squad-panel/../../etc/passwd", PanelDataRoot)
	if !errors.Is(err, ErrForbidden) {
		t.Errorf("expected ErrForbidden for traversal, got %v", err)
	}
}

func TestPathRejectsNullByte(t *testing.T) {
	_, err := Path("/var/lib/squad-panel/abc\x00/file", PanelDataRoot)
	if !errors.Is(err, ErrForbidden) {
		t.Errorf("expected ErrForbidden for null byte, got %v", err)
	}
}

func TestPanelSocketPath(t *testing.T) {
	if _, err := PanelSocketPath("/run/squad-panel/rnsquadjs/0196f0a2-1111-2222-3333-444444444444"); err != nil {
		t.Fatalf("expected socket subdir allowed, got %v", err)
	}
	for _, p := range []string{"/etc/passwd", "/run/squad-panel/rnsquadjs/../../../etc", "relative/path"} {
		if _, err := PanelSocketPath(p); err == nil {
			t.Fatalf("expected %q rejected", p)
		}
	}
}

// A sibling that merely shares the root's name as a string prefix is outside
// the root: "/var/lib/squad-panel-evil" must not pass for "/var/lib/squad-panel".
func TestPathRejectsSiblingSharingRootPrefix(t *testing.T) {
	root := "/var/lib/squad-panel"
	for _, p := range []string{
		root + "-evil",
		root + "-evil/configs/x.cfg",
		root + "2/configs",
		"/var/lib",
	} {
		if _, err := Path(p, root); !errors.Is(err, ErrForbidden) {
			t.Errorf("Path(%q) = %v, want ErrForbidden", p, err)
		}
	}
	for _, p := range []string{root, root + "/configs", root + "/"} {
		if _, err := Path(p, root); err != nil {
			t.Errorf("Path(%q) rejected: %v", p, err)
		}
	}
}

func TestPanelSocketPathRejectsSiblingSharingRootPrefix(t *testing.T) {
	if _, err := PanelSocketPath(PanelSocketRoot + "-evil/sock"); !errors.Is(err, ErrForbidden) {
		t.Errorf("expected sibling of the socket root rejected, got %v", err)
	}
}

func TestPathAcceptsUnderRoot(t *testing.T) {
	good := "/var/lib/squad-panel/configs/abcdef01-0000-1111-2222-333344445555/ServerConfig/Rcon.cfg"
	got, err := Path(good, PanelDataRoot)
	if err != nil {
		t.Fatalf("Path rejected good: %v", err)
	}
	if got != good {
		t.Errorf("Path mutated input: got %q want %q", got, good)
	}
}
