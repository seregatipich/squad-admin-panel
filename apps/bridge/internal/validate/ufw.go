package validate

import (
	"fmt"
	"net/netip"
	"regexp"
	"strings"
)

// UFWAction is add | remove.
func UFWAction(a string) error {
	if a != "add" && a != "remove" {
		return fmt.Errorf("%w: ufw action %q not in {add,remove}", ErrForbidden, a)
	}
	return nil
}

// UFWProto is tcp | udp.
func UFWProto(p string) error {
	if p != "tcp" && p != "udp" {
		return fmt.Errorf("%w: ufw proto %q not in {tcp,udp}", ErrForbidden, p)
	}
	return nil
}

// UFWPort bounds the port to the unprivileged user range.
func UFWPort(port int) error {
	if port < 1024 || port > 65535 {
		return fmt.Errorf("%w: ufw port %d outside 1024..65535", ErrForbidden, port)
	}
	return nil
}

// ufwCommentRegex matches the panel's own rule tags (squad-<kind>-<8 hex>):
// lowercase, starting with a letter, at most 64 characters. It keeps flag-like
// tokens, whitespace and control bytes out of the privileged ufw argv and of
// /etc/ufw/user.rules.
var ufwCommentRegex = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}$`)

// UFWComment accepts an empty comment (none is passed to ufw) or a tag
// matching ufwCommentRegex.
func UFWComment(comment string) error {
	if comment == "" {
		return nil
	}
	if !ufwCommentRegex.MatchString(comment) {
		return fmt.Errorf("%w: ufw comment %q must match %s", ErrForbidden, comment, ufwCommentRegex)
	}
	return nil
}

// UFWSource accepts the source of a source-restricted rule: one IP address or
// one CIDR block in canonical form (no host bits set). It refuses what would
// make the rule apply to every source again: the unspecified address, a
// zero-length prefix (`0.0.0.0/0`, `::/0`), `any` and the empty string. IPv6
// zones and IPv4-mapped IPv6 addresses are refused as ambiguous.
func UFWSource(source string) error {
	prefix, err := parseUFWSource(source)
	if err != nil {
		return fmt.Errorf("%w: ufw source %q is not an IP address or CIDR block", ErrForbidden, source)
	}
	if prefix.Addr().Is4In6() {
		return fmt.Errorf("%w: ufw source %q is an IPv4-mapped IPv6 address", ErrForbidden, source)
	}
	// A canonical zero-length prefix is the unspecified address, so this also
	// refuses `0.0.0.0/0` and `::/0`.
	if prefix.Addr().IsUnspecified() {
		return fmt.Errorf("%w: ufw source %q matches every address", ErrForbidden, source)
	}
	if prefix != prefix.Masked() {
		return fmt.Errorf("%w: ufw source %q has host bits set", ErrForbidden, source)
	}
	return nil
}

// parseUFWSource reads a bare address as a single-host prefix.
func parseUFWSource(source string) (netip.Prefix, error) {
	if strings.Contains(source, "/") {
		return netip.ParsePrefix(source)
	}
	addr, err := netip.ParseAddr(source)
	if err != nil {
		return netip.Prefix{}, err
	}
	if addr.Zone() != "" {
		return netip.Prefix{}, fmt.Errorf("zone %q", addr.Zone())
	}
	return addr.Prefix(addr.BitLen())
}
