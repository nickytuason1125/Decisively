import { memo } from 'react';
import { Cloud } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { CloudLLMSettings, type CloudStatusSummary } from '../CloudLLMSettings';
import { CloudEngineSettings } from '../CloudEngineSettings';

export const CloudSettingsModal = memo(function CloudSettingsModal({
  open,
  onClose,
  onStatus,
}: {
  open: boolean;
  onClose: () => void;
  onStatus: (s: CloudStatusSummary) => void;
}) {
  if (!open) return null;
  return (
    <Modal
      onClose={onClose}
      title="Cloud Engine"
      subtitle="Pay-per-use cloud processing"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="flex items-center gap-1 text-xs text-ink-3">
            <Cloud size={12} />
            Only small EXIF-stripped previews are sent
          </span>
          <Button variant="solid" onClick={onClose}>Done</Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <CloudEngineSettings />
        <CloudLLMSettings standalone onStatus={onStatus} />
      </div>
    </Modal>
  );
});
