import type { ReactNode } from 'react';
import { AlertCircle, Loader2, RotateCcw } from 'lucide-react';

export function Spinner({ size = 18 }: { size?: number }): ReactNode {
  return <Loader2 size={size} className="spin" aria-hidden="true" />;
}

export function LoadingBlock({ label = '正在加载…' }: { label?: string }): ReactNode {
  return (
    <div className="loading-block" role="status">
      <Spinner size={20} />
      <span>{label}</span>
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}): ReactNode {
  return (
    <div className="error-banner" role="alert">
      <AlertCircle size={18} aria-hidden="true" />
      <span className="error-banner-text">{message}</span>
      {onRetry ? (
        <button type="button" className="btn small ghost" onClick={onRetry}>
          <RotateCcw size={14} aria-hidden="true" />
          重试
        </button>
      ) : null}
    </div>
  );
}

export function NoticeBanner({
  tone = 'success',
  children,
  onClose,
}: {
  tone?: 'success' | 'info' | 'warn';
  children: ReactNode;
  onClose?: () => void;
}): ReactNode {
  return (
    <div className={`notice-banner ${tone}`} role="status">
      <span>{children}</span>
      {onClose ? (
        <button type="button" className="notice-close" onClick={onClose} aria-label="关闭提示">
          ×
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
}): ReactNode {
  return (
    <div className="empty-state">
      <div className="empty-icon" aria-hidden="true">
        {icon}
      </div>
      <h3>{title}</h3>
      {children ? <div className="empty-body">{children}</div> : null}
    </div>
  );
}
