import React from 'react';

export interface ToastMessage {
  id: number;
  level: 'success' | 'warn' | 'error';
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface ToastBannerProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export const ToastBanner: React.FC<ToastBannerProps> = ({ toast, onDismiss }) => {
  if (!toast) return null;
  return (
    <div className={`ym-toast-banner level-${toast.level}`} role="status">
      <span className={`ym-toast-dot level-${toast.level}`} />
      <span className="ym-toast-msg">{toast.message}</span>
      {toast.actionLabel && toast.onAction && (
        <button
          type="button"
          className="ym-toast-action"
          onClick={() => {
            toast.onAction?.();
            onDismiss();
          }}
        >
          {toast.actionLabel}
        </button>
      )}
      <button
        type="button"
        className="ym-toast-close"
        onClick={onDismiss}
        title="关闭提示"
      >
        ×
      </button>
    </div>
  );
};
