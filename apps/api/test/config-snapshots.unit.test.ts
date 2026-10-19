import { ALLOWED_CONFIG_FILES } from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import {
  configSnapshotInstallSnippet,
  hashConfigSnapshotToken,
  isSnapshotFile,
  maskSnapshotSecrets,
  mintConfigSnapshotToken,
  SNAPSHOT_FILES,
} from '../src/lib/config-snapshots.js';

describe('config snapshot helpers (#212)', () => {
  it('allows every editor file except License.cfg', () => {
    expect(SNAPSHOT_FILES).toEqual(ALLOWED_CONFIG_FILES.filter((n) => n !== 'License.cfg'));
    expect(isSnapshotFile('License.cfg')).toBe(false);
    expect(isSnapshotFile('Server.cfg')).toBe(true);
    expect(isSnapshotFile('Server.cfg.bak')).toBe(false);
  });

  it('mints prefixed tokens and stores only their sha-256', () => {
    const minted = mintConfigSnapshotToken();
    expect(minted.raw).toMatch(/^sqcs_[A-Za-z0-9_-]{43}$/);
    expect(minted.hash).toBe(hashConfigSnapshotToken(minted.raw));
    expect(minted.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(mintConfigSnapshotToken().raw).not.toBe(minted.raw);
  });

  it('masks remote-list credentials only in the remote-list files, idempotently', () => {
    const url = 'https://u:pw@lists.example/bans.cfg?token=abc&Key=def&keep=1#frag';
    const masked = maskSnapshotSecrets('RemoteBanListHosts.cfg', url);
    expect(masked).toBe(
      'https://u:********@lists.example/bans.cfg?token=********&Key=********&keep=1#frag',
    );
    expect(maskSnapshotSecrets('RemoteBanListHosts.cfg', masked)).toBe(masked);
    // Another file keeps its text: only the two URL list files carry credentials in URLs.
    expect(maskSnapshotSecrets('MOTD.cfg', url)).toBe(url);
  });

  it('masks a non-empty RCON password and leaves an empty one', () => {
    expect(maskSnapshotSecrets('Rcon.cfg', 'Password=secret\r\nPassword=\r\n')).toBe(
      'Password=********\r\nPassword=\r\n',
    );
  });

  it('builds an install snippet for the instance with a trimmed panel URL', () => {
    const snippet = configSnapshotInstallSnippet('https://panel.example/', 'raas-1', 'sqcs_x');
    expect(snippet).toContain('PANEL_URL=https://panel.example\n');
    expect(snippet).toContain("'sqcs_x' > /etc/squad-config-push/raas-1.token");
    expect(snippet).toContain('systemctl enable --now squad-config-push@raas-1.timer');
  });
});
