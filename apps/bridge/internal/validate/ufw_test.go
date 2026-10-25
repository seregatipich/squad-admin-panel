package validate

import (
	"errors"
	"strings"
	"testing"
)

func TestUFWAction(t *testing.T) {
	for _, good := range []string{"add", "remove"} {
		if err := UFWAction(good); err != nil {
			t.Errorf("%q should be allowed: %v", good, err)
		}
	}
	for _, bad := range []string{"", "delete", "purge", "allow"} {
		if err := UFWAction(bad); err == nil {
			t.Errorf("%q should be rejected", bad)
		}
	}
}

func TestUFWProto(t *testing.T) {
	for _, good := range []string{"tcp", "udp"} {
		if err := UFWProto(good); err != nil {
			t.Errorf("%q should be allowed: %v", good, err)
		}
	}
	for _, bad := range []string{"", "icmp", "raw", "any"} {
		if err := UFWProto(bad); err == nil {
			t.Errorf("%q should be rejected", bad)
		}
	}
}

func TestUFWPort(t *testing.T) {
	for _, good := range []int{1024, 7787, 27165, 65535} {
		if err := UFWPort(good); err != nil {
			t.Errorf("port %d should be allowed: %v", good, err)
		}
	}
	for _, bad := range []int{-1, 0, 22, 80, 1023, 65536, 100000} {
		if err := UFWPort(bad); err == nil {
			t.Errorf("port %d should be rejected", bad)
		}
	}
}

// Regression for #74 (finding #421): the ufw comment reached the privileged
// `ufw ... comment <comment>` argv unchecked, so a compromised API could
// write arbitrary strings (control bytes, huge values, flag-like tokens) into
// /etc/ufw/user.rules.
func TestUFWComment(t *testing.T) {
	for _, good := range []string{"", "squad-game", "squad-rcon-019dbaa5", "a" + strings.Repeat("b", 63)} {
		if err := UFWComment(good); err != nil {
			t.Errorf("%q should be allowed: %v", good, err)
		}
	}
	for _, bad := range []string{
		"-squad", "--force", "squad game", "squad\ngame", "Squad-Game", "squad_game",
		"9squad", "squad'x", "a" + strings.Repeat("b", 64),
	} {
		if err := UFWComment(bad); !errors.Is(err, ErrForbidden) {
			t.Errorf("%q should be rejected with ErrForbidden, got %v", bad, err)
		}
	}
}

// #262: the source of a restricted rule is one address or one CIDR block,
// never the whole internet and never free text.
func TestUFWSource(t *testing.T) {
	for _, good := range []string{"172.18.0.0/16", "10.0.0.5", "192.168.1.0/24", "fd00::/8", "2001:db8::1", "172.18.0.1/32"} {
		if err := UFWSource(good); err != nil {
			t.Errorf("UFWSource(%q) = %v, want nil", good, err)
		}
	}
	for _, bad := range []string{
		"", "any", "Anywhere", "0.0.0.0/0", "::/0", "0.0.0.0", "::",
		"172.18.0.5/16", "172.18.0.0/33", "fe80::1%eth0", "::ffff:10.0.0.1",
		" 10.0.0.5", "10.0.0.5 ", "10.0.0.0/8 to any", "--force", "10.0.0.0/",
	} {
		if err := UFWSource(bad); !errors.Is(err, ErrForbidden) {
			t.Errorf("UFWSource(%q) = %v, want ErrForbidden", bad, err)
		}
	}
}
