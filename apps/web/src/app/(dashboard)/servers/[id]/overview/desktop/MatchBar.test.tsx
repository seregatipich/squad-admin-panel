// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useId } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);

import { MatchBar } from './MatchBar';

describe('MatchBar', () => {
  it('показывает карту, онлайн и вызывает смену карты', async () => {
    const onChangeMap = vi.fn();
    render(
      <MatchBar
        currentMap="Narva_RAAS_v1"
        playerCount={32}
        maxPlayers={100}
        rconState="connected"
        teams={[
          { teamId: 1, title: 'США', faction: 'United States Army', players: 16 },
          { teamId: 2, title: 'РФ', faction: 'Russian Ground Forces', players: 16 },
        ]}
        canChangeMap
        canBroadcast={false}
        onChangeMap={onChangeMap}
        broadcastFieldId="broadcast"
      />,
    );

    expect(screen.getByRole('region', { name: 'Состояние матча' })).toHaveTextContent(
      'Narva_RAAS_v1',
    );
    expect(screen.getByText('32/100 игроков')).toBeInTheDocument();
    expect(screen.getByText('в эфире')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Сменить карту' }));
    expect(onChangeMap).toHaveBeenCalledOnce();
  });

  it('прячет смену карты без права', () => {
    render(
      <MatchBar
        currentMap={null}
        playerCount={undefined}
        maxPlayers={undefined}
        rconState="disconnected"
        teams={[]}
        canChangeMap={false}
        canBroadcast={false}
        onChangeMap={() => undefined}
        broadcastFieldId="broadcast"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Сменить карту' })).not.toBeInTheDocument();
    expect(screen.getByText('нет связи')).toBeInTheDocument();
  });

  it('переводит фокус в поле объявления', async () => {
    function Harness() {
      const fieldId = useId();
      return (
        <>
          <MatchBar
            currentMap={null}
            playerCount={1}
            maxPlayers={100}
            rconState="connected"
            teams={[]}
            canChangeMap={false}
            canBroadcast
            onChangeMap={() => undefined}
            broadcastFieldId={fieldId}
          />
          <input id={fieldId} />
        </>
      );
    }
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Объявление' }));
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });
});
