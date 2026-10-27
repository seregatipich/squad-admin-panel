import { describe, expect, it, vi } from 'vitest';
import { LogIngestor, type SquadFatalReport } from '../../src/log-ingest/parser/ingest.js';
import {
  detectSquadFatal,
  isBenignNoise,
  parseLine,
} from '../../src/log-ingest/parser/patterns.js';

const SERVER_ID = '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c5';

describe('log line prefix parser', () => {
  it('parses a Display-verbosity LogGameMode line', () => {
    const raw =
      '[2026.04.23-11.30.20:485][  0]LogGameMode: Display: Match State Changed from EnteringMap to WaitingToStart';
    const parsed = parseLine(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.category).toBe('LogGameMode');
    expect(parsed?.verbosity).toBe('Display');
    expect(parsed?.message).toBe('Match State Changed from EnteringMap to WaitingToStart');
  });

  it('parses a no-verbosity LogGameState line', () => {
    const raw = '[2026.04.23-11.30.20:497][  0]LogGameState: Match State Changed from X to Y';
    const parsed = parseLine(raw);
    expect(parsed?.verbosity).toBeNull();
    expect(parsed?.message).toBe('Match State Changed from X to Y');
  });

  it('filters the audio-export noise', () => {
    const noise = (line: string) => {
      const parsed = parseLine(`[2026.04.23-11.30.20:485][  0]${line}`);
      if (!parsed) throw new Error(`fixture did not parse: ${line}`);
      return isBenignNoise(parsed);
    };
    expect(
      noise('LogStreaming: Error: CreateExport: /Game/Vehicles/Foo EngineFailedStartAudio'),
    ).toBe(true);
    expect(noise('LogSquad: Error: Failed to spawn EquipableItem Foo')).toBe(true);
    expect(noise('LogRedpointEOS: Verbose: tick')).toBe(true);
    expect(noise('LogStreaming: Warning: Skipped failed export /Game/Foo')).toBe(true);
    expect(noise('LogGameMode: Display: Match State Changed')).toBe(false);
  });
});

describe('benign-noise filter against player-controlled text (regression #930)', () => {
  const EOS = '0002a10186d9414496bf20d22d3860ba';
  const STEAM = '76561198012345678';
  const SENDER = `${STEAM} [Online IDs: EOS: ${EOS} steam: ${STEAM}] Alpha Player`;

  it('a nickname containing a noise marker still produces player.connected', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    ing.ingest(
      `[2026.04.23-11.30.00:000][5]LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/X.X:PersistentLevel.BP_PlayerController_C_5 (IP: 203.0.113.9 | Online IDs: EOS: ${EOS} steam: ${STEAM})`,
    );
    const events = ing.ingest(
      '[2026.04.23-11.30.00:100][5]LogNet: Join succeeded: LogRedpointEOS: Verbose: ',
    );
    expect(events.map((event) => event.type)).toEqual(['player.connected']);
    expect((events[0]?.payload as Record<string, unknown>).name).toBe('LogRedpointEOS: Verbose: ');
  });

  it.each([
    'LogSquad: Error: Failed to spawn EquipableItem',
    'LogStreaming: Warning: Skipped failed export',
    'LogStreaming: Error: CreateExport: x EngineFailedStartAudio',
  ])('a chat message containing %j is still delivered', (marker) => {
    const onChat = vi.fn();
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000, onChat });
    ing.ingest(
      `[2026.04.23-11.30.20:485][123]LogSquad: ChatMessage: ${SENDER} : ChatAll : ${marker}`,
    );
    expect(onChat).toHaveBeenCalledTimes(1);
    expect(onChat.mock.calls[0]?.[0].message).toBe(marker);
  });
});

describe('LogIngestor event extraction', () => {
  const BIND_LINE =
    '[2026.04.23-11.30.37:617][742]LogNet: Created socket for bind address: 0.0.0.0:15000';
  const EXIT_LINE =
    '[2026.04.23-11.30.30:000][  0]LogCore: FUnixPlatformMisc::RequestExit(bForce=false, ReturnCode=129)';

  it('emits server.ready for a beacon bind line that follows an exit line, once', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    ing.ingest(EXIT_LINE);
    const right = ing.ingest(BIND_LINE);
    expect(right).toHaveLength(1);
    expect(right[0]?.type).toBe('server.ready');
    expect(ing.ingest(BIND_LINE)).toHaveLength(0);
  });

  it('emits nothing for a beacon bind line written at a map load (no exit line before it)', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    expect(ing.ingest(BIND_LINE)).toHaveLength(0);
  });

  it('ignores bind lines of other ports after an exit line', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    ing.ingest(EXIT_LINE);
    const wrong = ing.ingest(
      '[2026.04.23-11.30.37:617][742]LogNet: Created socket for bind address: 0.0.0.0:15001',
    );
    expect(wrong).toHaveLength(0);
    expect(ing.ingest(BIND_LINE)).toHaveLength(1);
  });

  it('emits match.started only on WaitingToStart -> InProgress', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    const noop = ing.ingest(
      '[2026.04.23-11.30.20:485][  0]LogGameMode: Display: Match State Changed from EnteringMap to WaitingToStart',
    );
    expect(noop).toHaveLength(0);
    const started = ing.ingest(
      '[2026.04.23-11.30.20:485][  0]LogGameMode: Display: Match State Changed from WaitingToStart to InProgress',
    );
    expect(started).toHaveLength(1);
    expect(started[0]?.type).toBe('match.started');
  });

  it('emits match.ended only on InProgress -> WaitingPostMatch', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    const ended = ing.ingest(
      '[2026.04.23-11.30.20:485][  0]LogGameMode: Display: Match State Changed from InProgress to WaitingPostMatch',
    );
    expect(ended).toHaveLength(1);
    expect(ended[0]?.type).toBe('match.ended');
  });

  it('emits server.stopped on exit code 143 (clean SIGTERM)', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    const ev = ing.ingest(
      '[2026.04.23-11.36.27:300][366]LogCore: FUnixPlatformMisc::RequestExit(bForce=false, ReturnCode=143)',
    );
    expect(ev).toHaveLength(1);
    expect(ev[0]?.type).toBe('server.stopped');
  });

  it.each([0, 129, 130, 143])('emits server.stopped on orderly exit code %i', (code) => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    const ev = ing.ingest(
      `[2026.09.09-00.00.17:974][  1]LogCore: FUnixPlatformMisc::RequestExit(bForce=false, ReturnCode=${code})`,
    );
    expect(ev).toHaveLength(1);
    expect(ev[0]?.type).toBe('server.stopped');
    expect(ev[0]?.payload).toEqual({ exit_code: code });
  });

  it.each([1, 134, 137, 139])('emits server.crashed on exit code %i', (code) => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    const ev = ing.ingest(
      `[2026.04.23-11.36.27:300][366]LogCore: FUnixPlatformMisc::RequestExit(bForce=true, ReturnCode=${code})`,
    );
    expect(ev).toHaveLength(1);
    expect(ev[0]?.type).toBe('server.crashed');
    expect(ev[0]?.payload).toEqual({ exit_code: code });
  });

  it('drops benign audio-export noise before parsing', () => {
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    expect(
      ing.ingest(
        '[2026.04.23-11.24.41:079][141]LogStreaming: Error: CreateExport: /Game/Vehicles/RHIB/BP_RHIB_Logistics - Could not find template object for EngineFailedStartAudio',
      ),
    ).toHaveLength(0);
  });
});

describe('Squad fatal/assertion detection', () => {
  it.each([
    '[2026.04.22-09.05.04:848][203]LogExit: Exiting.',
    '[2026.04.23-11.40.00:001][999]LogExit: Game engine shut down with exit code 0',
  ])('does not treat the orderly shutdown line %s as fatal', (line) => {
    expect(detectSquadFatal(line)).toBeNull();
  });

  it('LogIngestor does not raise onSquadFatal for an orderly LogExit line', () => {
    const onSquadFatal = vi.fn();
    const onParseError = vi.fn();
    const ing = new LogIngestor({
      serverId: SERVER_ID,
      beaconPort: 15000,
      onSquadFatal,
      onParseError,
    });
    ing.ingest('[2026.04.22-09.05.04:848][203]LogExit: Exiting.');
    expect(onSquadFatal).not.toHaveBeenCalled();
    expect(onParseError).not.toHaveBeenCalled();
  });

  it('detects Fatal error lines and exposes ts + msg', () => {
    const line =
      '[2026.04.23-11.41.10:500][123]Fatal error: Array index out of bounds: 5 from an array of size 3';
    const match = detectSquadFatal(line);
    expect(match?.ts).toBe('2026.04.23-11.41.10:500');
    expect(match?.message).toBe('Array index out of bounds: 5 from an array of size 3');
    expect(match?.file).toBeNull();
    expect(match?.line).toBeNull();
  });

  it('detects Assertion failed lines and exposes file + line', () => {
    const line =
      'Assertion failed: !Children.Contains(Other) [File:/SquadGame/SCharacter.cpp Line: 1842]';
    const match = detectSquadFatal(line);
    expect(match?.message).toBe('!Children.Contains(Other)');
    expect(match?.file).toBe('/SquadGame/SCharacter.cpp');
    expect(match?.line).toBe(1842);
    expect(match?.ts).toBeNull();
  });

  it('detects an Assertion failed line behind the standard log prefix', () => {
    const line =
      '[2026.04.23-11.41.10:500][123]LogOutputDevice: Error: Assertion failed: bIsValid [File:/SquadGame/Foo.cpp Line: 42]';
    expect(detectSquadFatal(line)?.file).toBe('/SquadGame/Foo.cpp');
  });

  it('ignores an assertion string typed into player chat', () => {
    const line =
      '[2026.04.23-11.41.10:500][123]LogSquad: ChatMessage: Player : ChatAll : Assertion failed: x [File:/a.cpp Line: 1]';
    expect(detectSquadFatal(line)).toBeNull();
  });

  it('LogIngestor invokes onSquadFatal once per matching line for each remaining pattern', () => {
    const onSquadFatal = vi.fn();
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000, onSquadFatal });

    ing.ingest('[2026.04.23-11.41.10:500][123]Fatal error: nullptr deref in FStreamingManager');
    ing.ingest('Assertion failed: bIsValid [File:/SquadGame/Foo.cpp Line: 42]');

    expect(onSquadFatal).toHaveBeenCalledTimes(2);
    const calls = onSquadFatal.mock.calls.map((c) => c[0] as SquadFatalReport);
    expect(calls[0]?.message).toBe('nullptr deref in FStreamingManager');
    expect(calls[0]?.ts).toBe('2026.04.23-11.41.10:500');
    expect(calls[0]?.file).toBeNull();
    expect(calls[0]?.line).toBeNull();
    expect(calls[1]?.file).toBe('/SquadGame/Foo.cpp');
    expect(calls[1]?.line).toBe(42);
    expect(calls[1]?.raw).toBe('Assertion failed: bIsValid [File:/SquadGame/Foo.cpp Line: 42]');
  });

  it('does not invoke onSquadFatal for ordinary log lines', () => {
    const onSquadFatal = vi.fn();
    const ing = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000, onSquadFatal });
    ing.ingest(
      '[2026.04.23-11.30.20:485][  0]LogGameMode: Display: Match State Changed from X to Y',
    );
    expect(onSquadFatal).not.toHaveBeenCalled();
  });
});
