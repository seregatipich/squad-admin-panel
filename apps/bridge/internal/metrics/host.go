// Package metrics reads the host's OS release, kernel, CPU, and
// utilisation stats for host_info / host_metrics RPC methods.
package metrics

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

// HostInfo is the static snapshot returned by host_info.
type HostInfo struct {
	Hostname      string   `json:"hostname"`
	OSName        string   `json:"os_name"`
	OSVersion     string   `json:"os_version"`
	Kernel        string   `json:"kernel"`
	Arch          string   `json:"arch"`
	CPUModel      string   `json:"cpu_model"`
	CPUCores      int      `json:"cpu_cores"`
	RAMTotalBytes int64    `json:"ram_total_bytes"`
	UptimeSeconds int64    `json:"uptime_seconds"`
	DockerVersion string   `json:"docker_version"`
	IPAddresses   []string `json:"ip_addresses"`
}

// HostMetrics is the live sample returned by host_metrics.
type HostMetrics struct {
	CPUPercent       float64   `json:"cpu_percent"`
	RAMUsedBytes     int64     `json:"ram_used_bytes"`
	RAMTotalBytes    int64     `json:"ram_total_bytes"`
	DiskUsedBytes    int64     `json:"disk_used_bytes"`
	DiskTotalBytes   int64     `json:"disk_total_bytes"`
	NetRxBytesPerSec float64   `json:"net_rx_bytes_per_sec"`
	NetTxBytesPerSec float64   `json:"net_tx_bytes_per_sec"`
	LoadAvg1m        float64   `json:"load_avg_1m"`
	LoadAvg5m        float64   `json:"load_avg_5m"`
	LoadAvg15m       float64   `json:"load_avg_15m"`
	SampledAt        time.Time `json:"sampled_at"`
}

var (
	staticInfoOnce sync.Once
	staticInfo     HostInfo
	// dockerVersionFn is readDockerVersion; tests count its calls.
	dockerVersionFn = readDockerVersion
)

// loadStaticInfo reads the host facts that do not change while the bridge
// runs: hostname, OS release, kernel, CPU model and count, total RAM and the
// docker client version (a `docker --version` fork).
func loadStaticInfo() HostInfo {
	hn, _ := os.Hostname()
	h := HostInfo{
		Hostname: hn,
		Arch:     runtime.GOARCH,
		CPUCores: runtime.NumCPU(),
	}
	h.OSName, h.OSVersion = readOSRelease()
	h.Kernel = readKernelVersion()
	h.CPUModel = readCPUModel()
	if mem, err := readMemTotal(); err == nil {
		h.RAMTotalBytes = mem
	}
	h.DockerVersion = dockerVersionFn()
	return h
}

// Info returns HostInfo. The static facts (see loadStaticInfo) are read once,
// on the first call; every call refreshes only what can change: the uptime and
// the IP addresses. A docker upgrade shows up after the next bridge restart.
func Info() (HostInfo, error) {
	staticInfoOnce.Do(func() { staticInfo = loadStaticInfo() })
	h := staticInfo
	h.IPAddresses = []string{}
	if up, err := readUptime(); err == nil {
		h.UptimeSeconds = up
	}
	if ips := readIPAddresses(); ips != nil {
		h.IPAddresses = ips
	}
	return h, nil
}

// MetricsCache holds the last raw sample so consecutive host_metrics RPC
// calls produce real CPU / network rate deltas. It is the only host_metrics
// sampling path: capturing two samples back-to-back inside one RPC call would
// make dt effectively microseconds and every rate 0.
type MetricsCache struct {
	mu   sync.Mutex
	last *sample
	// rates is the CPU and network part of the latest delta that was
	// computed; a call that comes too soon after `last` answers with it
	// instead of zeros.
	rates     HostMetrics
	capture   func() *sample
	now       func() time.Time
	threshold time.Duration
}

// NewMetricsCache builds a cache. capture and now are injectable so tests
// can drive the cache deterministically. threshold is the minimum age of
// the previous sample before we'll compute a delta against it (200ms is
// reasonable for the 4s api poll cadence).
func NewMetricsCache(capture func() *sample, now func() time.Time, threshold time.Duration) *MetricsCache {
	if capture == nil {
		capture = captureSample
	}
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	return &MetricsCache{capture: capture, now: now, threshold: threshold}
}

// Sample returns a HostMetrics whose CPU and network rates are computed
// against the cached baseline sample. The baseline only advances when a delta
// is computed: a call within `threshold` of it (two pollers sharing the cache,
// the 15 s sampler and a dashboard) must not move it, or the next caller
// would measure its rate over the few milliseconds in between and the
// sampler would record a zero sample. Such a call answers with the latest
// computed rates. The very first call has no baseline and returns zeros.
func (c *MetricsCache) Sample(mountpoint string) HostMetrics {
	c.mu.Lock()
	defer c.mu.Unlock()

	cur := c.capture()
	m := HostMetrics{SampledAt: c.now().UTC()}

	switch {
	case c.last == nil, cur.sampledAt.Before(c.last.sampledAt):
		// No baseline yet, or the clock stepped back and the old one is useless.
		c.last = cur
	case cur.sampledAt.Sub(c.last.sampledAt) >= c.threshold:
		dt := cur.sampledAt.Sub(c.last.sampledAt)
		c.rates = HostMetrics{CPUPercent: cpuPercent(c.last, cur)}
		if secs := dt.Seconds(); secs > 0 {
			rx, tx := netDelta(c.last.net, cur.net)
			c.rates.NetRxBytesPerSec = float64(rx) / secs
			c.rates.NetTxBytesPerSec = float64(tx) / secs
		}
		c.last = cur
	}
	m.CPUPercent = c.rates.CPUPercent
	m.NetRxBytesPerSec = c.rates.NetRxBytesPerSec
	m.NetTxBytesPerSec = c.rates.NetTxBytesPerSec

	if mem, err := readMemUsed(); err == nil {
		m.RAMUsedBytes = mem.used
		m.RAMTotalBytes = mem.total
	}
	if du, err := readDisk(mountpoint); err == nil {
		m.DiskUsedBytes = du.used
		m.DiskTotalBytes = du.total
	}
	if la1, la5, la15, err := readLoadAvg(); err == nil {
		m.LoadAvg1m = la1
		m.LoadAvg5m = la5
		m.LoadAvg15m = la15
	}
	return m
}

// sample is the raw counters we cache between host_metrics calls.
type sample struct {
	idle, total uint64
	// net holds cumulative counters per physical interface, keyed by name.
	net       map[string]netCounters
	sampledAt time.Time
}

// netCounters are one interface's cumulative byte counters from
// /proc/net/dev.
type netCounters struct {
	rx, tx uint64
}

func captureSample() *sample {
	s := &sample{sampledAt: time.Now().UTC()}
	if idle, total, err := readCPU(); err == nil {
		s.idle, s.total = idle, total
	}
	s.net = readNet()
	return s
}

// cpuPercent returns busy CPU time between two samples as 0–100. Counters
// that stepped backwards (idle can on some kernels) yield a clamped value
// instead of a uint64 wrap-around.
func cpuPercent(prev, cur *sample) float64 {
	if cur.total <= prev.total {
		return 0
	}
	totalDelta := cur.total - prev.total
	var idleDelta uint64
	if cur.idle > prev.idle {
		idleDelta = min(cur.idle-prev.idle, totalDelta)
	}
	return 100.0 * (1.0 - float64(idleDelta)/float64(totalDelta))
}

// netDelta sums the per-interface byte increases between two samples. An
// interface missing from either sample (a container's veth came or went,
// a NIC was renamed) or whose counter went backwards (reset) contributes
// nothing, so the total can never wrap around.
func netDelta(prev, cur map[string]netCounters) (rx, tx uint64) {
	for name, c := range cur {
		p, ok := prev[name]
		if !ok {
			continue
		}
		if c.rx >= p.rx {
			rx += c.rx - p.rx
		}
		if c.tx >= p.tx {
			tx += c.tx - p.tx
		}
	}
	return rx, tx
}

func readOSRelease() (name, version string) {
	f, err := os.Open("/etc/os-release")
	if err != nil {
		return "unknown", ""
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "NAME=") {
			name = strings.Trim(strings.TrimPrefix(line, "NAME="), `"`)
		} else if strings.HasPrefix(line, "VERSION=") {
			version = strings.Trim(strings.TrimPrefix(line, "VERSION="), `"`)
		}
	}
	return
}

func readKernelVersion() string {
	var utsname unix.Utsname
	if err := unix.Uname(&utsname); err != nil {
		return "unknown"
	}
	return strings.TrimRight(string(utsname.Release[:]), "\x00")
}

func readCPUModel() string {
	f, err := os.Open("/proc/cpuinfo")
	if err != nil {
		return "unknown"
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "model name") {
			parts := strings.SplitN(line, ":", 2)
			if len(parts) == 2 {
				return strings.TrimSpace(parts[1])
			}
		}
	}
	return "unknown"
}

func readMemTotal() (int64, error) {
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return 0, err
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "MemTotal:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				kb, _ := strconv.ParseInt(fields[1], 10, 64)
				return kb * 1024, nil
			}
		}
	}
	return 0, nil
}

type memStats struct {
	total, used int64
}

func readMemUsed() (memStats, error) {
	var m memStats
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return m, err
	}
	defer f.Close()
	var memTotal, memAvail int64
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := scanner.Text()
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		kb, _ := strconv.ParseInt(fields[1], 10, 64)
		switch fields[0] {
		case "MemTotal:":
			memTotal = kb * 1024
		case "MemAvailable:":
			memAvail = kb * 1024
		}
	}
	m.total = memTotal
	m.used = memTotal - memAvail
	return m, nil
}

func readCPU() (idle, total uint64, err error) {
	f, err := os.Open("/proc/stat")
	if err != nil {
		return 0, 0, err
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	if !scanner.Scan() {
		return 0, 0, nil
	}
	line := scanner.Text()
	fields := strings.Fields(line)
	if len(fields) < 5 || fields[0] != "cpu" {
		return 0, 0, nil
	}
	var vals []uint64
	for _, f := range fields[1:] {
		v, _ := strconv.ParseUint(f, 10, 64)
		vals = append(vals, v)
	}
	if len(vals) < 4 {
		return 0, 0, nil
	}
	idle = vals[3]
	for _, v := range vals {
		total += v
	}
	return
}

func readNet() map[string]netCounters {
	f, err := os.Open("/proc/net/dev")
	if err != nil {
		return nil
	}
	defer f.Close()
	return parseNetDev(f)
}

// virtualIfacePrefixes are interfaces whose traffic is already counted on
// the physical NIC (container veth pairs, docker bridges) or never leaves
// the host (loopback). Counting them would report container traffic up to
// three times.
var virtualIfacePrefixes = []string{"lo", "veth", "docker", "br-"}

// parseNetDev reads /proc/net/dev content and returns cumulative counters
// for every non-virtual interface.
func parseNetDev(r io.Reader) map[string]netCounters {
	out := map[string]netCounters{}
	scanner := bufio.NewScanner(r)
	scanner.Scan() // header
	scanner.Scan() // header
	for scanner.Scan() {
		name, rest, ok := strings.Cut(scanner.Text(), ":")
		if !ok {
			continue
		}
		name = strings.TrimSpace(name)
		if isVirtualIface(name) {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) < 9 {
			continue
		}
		rx, _ := strconv.ParseUint(fields[0], 10, 64)
		tx, _ := strconv.ParseUint(fields[8], 10, 64)
		out[name] = netCounters{rx: rx, tx: tx}
	}
	return out
}

func isVirtualIface(name string) bool {
	for _, prefix := range virtualIfacePrefixes {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

type diskStats struct {
	used, total int64
}

func readDisk(mountpoint string) (diskStats, error) {
	var fs unix.Statfs_t
	if err := unix.Statfs(mountpoint, &fs); err != nil {
		return diskStats{}, err
	}
	blockSize := int64(fs.Bsize)
	total := int64(fs.Blocks) * blockSize
	free := int64(fs.Bavail) * blockSize
	return diskStats{total: total, used: total - free}, nil
}

// uptimePath / loadAvgPath are package-level so tests can swap in fixtures.
var (
	uptimePath  = "/proc/uptime"
	loadAvgPath = "/proc/loadavg"
)

func readUptime() (int64, error) {
	b, err := os.ReadFile(uptimePath)
	if err != nil {
		return 0, err
	}
	return parseUptime(string(b))
}

func parseUptime(content string) (int64, error) {
	fields := strings.Fields(content)
	if len(fields) < 1 {
		return 0, fmt.Errorf("empty uptime input")
	}
	secs, err := strconv.ParseFloat(fields[0], 64)
	if err != nil {
		return 0, fmt.Errorf("parse uptime: %w", err)
	}
	return int64(secs + 0.5), nil
}

func readLoadAvg() (la1, la5, la15 float64, err error) {
	b, readErr := os.ReadFile(loadAvgPath)
	if readErr != nil {
		return 0, 0, 0, readErr
	}
	return parseLoadAvg(string(b))
}

func parseLoadAvg(content string) (la1, la5, la15 float64, err error) {
	fields := strings.Fields(content)
	if len(fields) < 3 {
		return 0, 0, 0, fmt.Errorf("loadavg has %d fields, need >=3", len(fields))
	}
	la1, err = strconv.ParseFloat(fields[0], 64)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("parse la1: %w", err)
	}
	la5, err = strconv.ParseFloat(fields[1], 64)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("parse la5: %w", err)
	}
	la15, err = strconv.ParseFloat(fields[2], 64)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("parse la15: %w", err)
	}
	return la1, la5, la15, nil
}

// readDockerVersion runs `docker --version` with a 2s timeout. Returns the
// trimmed stdout on success, "" otherwise. Best-effort by design — host_info
// must not hang or fail when docker is missing or the daemon is wedged.
func readDockerVersion() string {
	if _, err := exec.LookPath("docker"); err != nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "docker", "--version").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func readIPAddresses() []string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return []string{}
	}
	return filterIPs(addrs)
}

func filterIPs(addrs []net.Addr) []string {
	out := []string{}
	for _, a := range addrs {
		var ip net.IP
		switch v := a.(type) {
		case *net.IPNet:
			ip = v.IP
		case *net.IPAddr:
			ip = v.IP
		}
		if ip == nil {
			continue
		}
		v4 := ip.To4()
		if v4 == nil {
			continue
		}
		if v4.IsLoopback() || v4.IsLinkLocalUnicast() {
			continue
		}
		out = append(out, v4.String())
	}
	sort.Strings(out)
	return out
}
