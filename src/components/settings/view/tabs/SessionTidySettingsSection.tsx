import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useSessionTidySettings } from '../../../../hooks/useSessionTidySettings';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';

const HIDE_PRESETS = [0, 24, 48, 72, 168, 336];
const ARCHIVE_PRESETS = [0, 7, 14, 30, 60, 90, 180];

const selectClassName =
  'w-full rounded-lg border border-input bg-card p-2.5 text-sm text-foreground touch-manipulation focus:border-primary focus:ring-1 focus:ring-primary sm:w-36';

function withCurrent(presets: number[], current: number): number[] {
  return presets.includes(current) ? presets : [...presets, current].sort((a, b) => a - b);
}

function hoursLabel(hours: number): string {
  if (hours === 0) return 'Never';
  if (hours % 24 === 0) {
    const days = hours / 24;
    return days % 7 === 0 ? `${days / 7} week${days === 7 ? '' : 's'}` : `${days} day${days === 1 ? '' : 's'} (${hours} h)`;
  }
  return `${hours} hours`;
}

function daysLabel(days: number): string {
  return days === 0 ? 'Never' : `${days} day${days === 1 ? '' : 's'}`;
}

/**
 * Sidebar tidiness: when quiet sessions fold under "Older" in each project and
 * when the server archives them. Archiving only hides a session; its transcript
 * stays on disk and new activity brings it back.
 */
export default function SessionTidySettingsSection() {
  const { t } = useTranslation('settings');
  const { settings, save } = useSessionTidySettings();
  const [status, setStatus] = useState<string | null>(null);

  const update = async (patch: Partial<typeof settings>) => {
    setStatus(null);
    try {
      const archived = await save({ ...settings, ...patch });
      setStatus(
        archived > 0
          ? t('sessionTidy.savedArchived', 'Saved. Archived {{count}} inactive sessions.', { count: archived })
          : t('sessionTidy.saved', 'Saved.'),
      );
    } catch {
      setStatus(t('sessionTidy.saveFailed', 'Could not save. Try again.'));
    }
  };

  return (
    <SettingsSection title={t('sessionTidy.title', 'Sidebar sessions')}>
      <SettingsCard divided>
        <SettingsRow
          label={t('sessionTidy.hide.label', 'Fold inactive sessions after')}
          description={t(
            'sessionTidy.hide.description',
            'Sessions with no new messages for this long move under "Older" in their project. The three newest, pinned, running and open sessions always stay visible.',
          )}
        >
          <select
            aria-label={t('sessionTidy.hide.label', 'Fold inactive sessions after')}
            value={settings.hideAfterHours}
            onChange={(event) => void update({ hideAfterHours: Number(event.target.value) })}
            className={selectClassName}
          >
            {withCurrent(HIDE_PRESETS, settings.hideAfterHours).map((hours) => (
              <option key={hours} value={hours}>{hoursLabel(hours)}</option>
            ))}
          </select>
        </SettingsRow>
        <SettingsRow
          label={t('sessionTidy.archive.label', 'Archive inactive sessions after')}
          description={t(
            'sessionTidy.archive.description',
            'Archived sessions leave the sidebar but keep their transcript; restore them from the archive or by continuing them. Pinned sessions are never archived.',
          )}
        >
          <select
            aria-label={t('sessionTidy.archive.label', 'Archive inactive sessions after')}
            value={settings.archiveAfterDays}
            onChange={(event) => void update({ archiveAfterDays: Number(event.target.value) })}
            className={selectClassName}
          >
            {withCurrent(ARCHIVE_PRESETS, settings.archiveAfterDays).map((days) => (
              <option key={days} value={days}>{daysLabel(days)}</option>
            ))}
          </select>
        </SettingsRow>
        {status && (
          <div role="status" className="px-4 py-2 text-xs text-muted-foreground">
            {status}
          </div>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
