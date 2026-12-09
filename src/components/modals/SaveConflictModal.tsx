import React from 'react';
import './SaveConflictModal.css';

interface SaveConflictModalProps {
  /** When the conflicting server version was saved. */
  serverUpdatedAt: number;
  onKeepMine: () => void;
  onLoadServer: () => void;
  onSaveCopy: () => void;
}

/**
 * Shown when the model was saved somewhere else (another tab or device) while
 * this editor had unsaved changes.
 */
export const SaveConflictModal: React.FC<SaveConflictModalProps> = ({
  serverUpdatedAt,
  onKeepMine,
  onLoadServer,
  onSaveCopy,
}) => (
  <div className="modal-overlay">
    <div className="modal-content" role="alertdialog" aria-labelledby="save-conflict-title">
      <h2 id="save-conflict-title">This model changed elsewhere</h2>
      <p>
        A newer version was saved {new Date(serverUpdatedAt).toLocaleString()}, probably from another tab or
        device. Your unsaved changes here are based on an older version.
      </p>
      <ul style={{ marginLeft: '1.5rem', marginBottom: '1rem', lineHeight: '1.6' }}>
        <li><strong>Keep mine:</strong> overwrite the newer version with what you see here</li>
        <li><strong>Load newer version:</strong> discard your changes here</li>
        <li><strong>Save mine as a copy:</strong> keep both, as separate models</li>
      </ul>
      <div className="modal-actions conflict-actions">
        <button className="button button-secondary" onClick={onSaveCopy}>
          Save mine as a copy
        </button>
        <button className="button button-secondary" onClick={onKeepMine}>
          Keep mine
        </button>
        <button className="button button-primary" onClick={onLoadServer}>
          Load newer version
        </button>
      </div>
    </div>
  </div>
);
