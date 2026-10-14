// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ManagedFileBanners } from './ManagedFileBanners';

afterEach(cleanup);

function renderBanners(overrides: Partial<Parameters<typeof ManagedFileBanners>[0]> = {}) {
  return render(
    <ManagedFileBanners
      serverId="srv-1"
      selected="Rcon.cfg"
      isManagedRotation={false}
      isManagedAdmins={false}
      segmentNotice={false}
      {...overrides}
    />,
  );
}

describe('ManagedFileBanners', () => {
  it('shows nothing for an ordinary file', () => {
    const { container } = renderBanners();

    expect(container).toBeEmptyDOMElement();
  });

  it('points a rotation file to the rotation page', () => {
    renderBanners({ selected: 'LayerRotation.cfg', isManagedRotation: true });

    expect(screen.getByText('Managed-сегмент управляется панелью')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '«Ротация»' })).toHaveAttribute(
      'href',
      '/servers/srv-1/rotation',
    );
  });

  it('points License.cfg to the server settings page', () => {
    renderBanners({ selected: 'License.cfg' });

    expect(screen.getByText('Файл управляется панелью')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '«Настройки»' })).toHaveAttribute(
      'href',
      '/servers/srv-1/settings',
    );
  });

  it('explains the //SQUAD-PANEL block of Admins.cfg and links to the groups page', () => {
    renderBanners({ selected: 'Admins.cfg', isManagedAdmins: true });

    expect(screen.getByTestId('managed-admins-banner')).toHaveTextContent(
      'Блок //SQUAD-PANEL управляется панелью',
    );
    expect(screen.getByRole('link', { name: '«Группы»' })).toHaveAttribute(
      'href',
      '/settings/groups',
    );
  });

  it('tells the operator that an edit of the managed block was undone', () => {
    renderBanners({ selected: 'Admins.cfg', isManagedAdmins: true, segmentNotice: true });

    expect(screen.getByTestId('managed-segment-notice')).toHaveTextContent(
      'Правка managed-сегмента отменена',
    );
  });

  it('does not show the undo notice by default', () => {
    renderBanners({ selected: 'Admins.cfg', isManagedAdmins: true });

    expect(screen.queryByTestId('managed-segment-notice')).not.toBeInTheDocument();
  });
});
