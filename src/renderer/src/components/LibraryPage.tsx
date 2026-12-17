import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, FolderOpen, Play, RefreshCw, Search, Sparkles, Trash2, X } from 'lucide-react';
import type { SampleMeta, TutorialFilter, TutorialSummary } from '@shared/types';
import { api, errorText, unwrap } from '../api';
import { EmptyState, ErrorBanner, NoticeBanner, Spinner } from './Bits';
import { Modal } from './Modal';
import { TutorialCard } from './TutorialCard';

type Filter = TutorialFilter;

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'draft', label: '草稿' },
  { value: 'exported', label: '已导出' },
];

interface Notice {
  tone: 'success' | 'info' | 'warn';
  text: string;
}

export function LibraryPage({ mode }: { mode: 'library' | 'trash' }): ReactNode {
  const navigate = useNavigate();
  const trash = mode === 'trash';
  const [items, setItems] = useState<TutorialSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [samples, setSamples] = useState<SampleMeta[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [loadingSamples, setLoadingSamples] = useState(false);
  const [renameTarget, setRenameTarget] = useState<TutorialSummary | null>(null);
  const [renameText, setRenameText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<TutorialSummary | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<TutorialSummary | null>(null);
  const [purgeText, setPurgeText] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [aiLabel, setAiLabel] = useState('查看状态');

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let cancelled = false;
    setRefreshing(true);
    setError(null);
    void (async () => {
      try {
        const list = await unwrap(
          api.tutorials.list({
            view: mode,
            filter: trash ? 'all' : filter,
            query: debounced || undefined,
          }),
        );
        if (!cancelled) setItems(list);
      } catch (err) {
        if (!cancelled) {
          setError(errorText(err));
          setItems((previous) => previous ?? []);
        }
      } finally {
        if (!cancelled) setRefreshing(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, filter, debounced, reloadKey, trash]);

  useEffect(() => {
    let cancelled = false;
    void api.samples
      .list()
      .then((result) => {
        if (!cancelled && result.ok) setSamples(result.value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    if (trash) return;
    let cancelled = false;
    void api.ai
      .settings()
      .then((result) => {
        if (cancelled || !result.ok) return;
        setAiLabel(result.value.enabled && result.value.hasKey ? '已启用' : '未配置');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [trash]);

  const hasActiveFilter = query.trim().length > 0 || (!trash && filter !== 'all');

  const reload = (): void => setReloadKey((value) => value + 1);
  const closeModals = (): void => {
    if (busy) return;
    setRenameTarget(null);
    setDeleteTarget(null);
    setPurgeTarget(null);
    setModalError(null);
  };

  const loadSamples = async (): Promise<void> => {
    if (loadingSamples) return;
    setLoadingSamples(true);
    setSampleError(null);
    try {
      const result = await unwrap(api.samples.load());
      const reused = result.opened > 0 ? `，复用 ${result.opened} 个未修改副本` : '';
      setNotice({
        tone: 'success',
        text: `已加载 ${result.tutorialIds.length} 个示例教程（新建 ${result.created} 个${reused}）。示例同样可以重命名、移入回收站和继续编辑。`,
      });
      reload();
    } catch (err) {
      setSampleError(errorText(err, '示例加载失败，请稍后重试。'));
    } finally {
      setLoadingSamples(false);
    }
  };

  const submitRename = async (): Promise<void> => {
    if (!renameTarget) return;
    const title = renameText.trim();
    if (!title) {
      setModalError('标题不能为空。');
      return;
    }
    if (title.length > 80) {
      setModalError('标题不能超过 80 个字符。');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      await unwrap(api.tutorials.rename(renameTarget.id, title));
      setRenameTarget(null);
      setNotice({ tone: 'success', text: `已重命名为「${title}」。` });
      reload();
    } catch (err) {
      setModalError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const submitDelete = async (): Promise<void> => {
    if (!deleteTarget) return;
    setBusy(true);
    setModalError(null);
    try {
      await unwrap(api.tutorials.softDelete(deleteTarget.id));
      setNotice({ tone: 'info', text: `「${deleteTarget.title}」已移入回收站，可随时恢复。` });
      setDeleteTarget(null);
      reload();
    } catch (err) {
      setModalError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const restoreItem = async (item: TutorialSummary): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await unwrap(api.tutorials.restore(item.id));
      setNotice({ tone: 'success', text: `「${item.title}」已恢复到教程库。` });
      reload();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const submitPurge = async (): Promise<void> => {
    if (!purgeTarget) return;
    if (purgeText !== '彻底删除') {
      setModalError('请输入「彻底删除」四个字以确认。');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      await unwrap(api.tutorials.purge(purgeTarget.id, purgeText));
      setNotice({ tone: 'warn', text: `「${purgeTarget.title}」及其步骤、截图已彻底删除，无法恢复。` });
      setPurgeTarget(null);
      reload();
    } catch (err) {
      setModalError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const clearFilters = (): void => {
    setQuery('');
    setFilter('all');
  };

  return (
    <section className="library-page">
      <div className="hero hero-compact">
        <div className="hero-copy">
          <div className="eyebrow">
            {trash ? <Trash2 size={14} aria-hidden="true" /> : <FolderOpen size={14} aria-hidden="true" />}
            {trash ? '回收站' : '教程库'}
          </div>
          <h1>{trash ? '已删除的教程' : '把一次桌面操作，变成一份照着能完成的教程'}</h1>
          <p>
            {trash
              ? '删除的教程会先保存在这里，确认不再需要后再彻底删除。'
              : '打开教程继续编辑，或从一次真实录制开始。录制时主窗口自动隐藏，右上角悬浮胶囊可补一步、暂停或停止。'}
          </p>
        </div>
        {!trash ? (
          <div className="hero-actions">
            <button type="button" className="btn primary big" onClick={() => navigate('/record')}>
              <Play size={17} aria-hidden="true" />
              开始录制
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={loadingSamples}
              onClick={() => void loadSamples()}
            >
              {loadingSamples ? <Spinner size={15} /> : <Sparkles size={15} aria-hidden="true" />}
              加载示例
            </button>
            <button
              type="button"
              className="ai-status-pill"
              title="AI 助手设置与运行记录"
              onClick={() => navigate('/ai')}
            >
              <Sparkles size={14} aria-hidden="true" />
              AI 助手 · {aiLabel}
            </button>
          </div>
        ) : null}
      </div>

      {notice ? (
        <NoticeBanner tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}
        </NoticeBanner>
      ) : null}
      {actionError ? <ErrorBanner message={actionError} /> : null}

      <div className="toolbar">
        <div className="search-box">
          <Search size={17} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索教程标题或摘要"
            aria-label="搜索教程"
            maxLength={100}
          />
          {query ? (
            <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
              <X size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {!trash ? (
          <div className="segmented" role="tablist" aria-label="按状态筛选">
            {FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={filter === option.value}
                className={filter === option.value ? 'active' : ''}
                onClick={() => setFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
        <button
          type="button"
          className="btn ghost icon-only"
          title="刷新列表"
          aria-label="刷新列表"
          onClick={reload}
          disabled={refreshing}
        >
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} aria-hidden="true" />
        </button>
      </div>

      {items === null ? (
        <div className="card-grid" aria-label="正在加载教程">
          {[0, 1, 2].map((key) => (
            <div className="tcard skeleton" key={key}>
              <div className="skeleton-cover" />
              <div className="skeleton-body">
                <div className="skeleton-line w70" />
                <div className="skeleton-line w90" />
                <div className="skeleton-line w50" />
              </div>
            </div>
          ))}
        </div>
      ) : error && items.length === 0 ? (
        <ErrorBanner message={`教程列表加载失败：${error}`} onRetry={reload} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={
            trash ? <Trash2 size={28} /> : hasActiveFilter ? <Search size={28} /> : <BookOpen size={28} />
          }
          title={trash ? '回收站是空的' : hasActiveFilter ? '没有匹配的教程' : '还没有教程'}
        >
          {trash ? (
            <>
              <p>删除的教程会出现在这里，可以恢复回教程库。</p>
              <button type="button" className="btn primary" onClick={() => navigate('/')}>
                返回教程库
              </button>
            </>
          ) : hasActiveFilter ? (
            <>
              <p>换一个关键词，或清除筛选条件后再试。</p>
              <button type="button" className="btn primary" onClick={clearFilters}>
                清除筛选
              </button>
            </>
          ) : (
            <>
              <p>
                可以一键载入两个内置示例，直接体验教程库和编辑器；或者按 Ctrl + Alt + R
                录制你自己的第一个教程。
              </p>
              <div className="empty-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={loadingSamples}
                  onClick={() => void loadSamples()}
                >
                  {loadingSamples ? <Spinner size={16} /> : <Sparkles size={16} aria-hidden="true" />}
                  加载示例教程
                </button>
              </div>
            </>
          )}
        </EmptyState>
      ) : (
        <>
          {error ? (
            <ErrorBanner message={`刷新失败，当前显示的是之前的结果：${error}`} onRetry={reload} />
          ) : null}
          <div className="list-head">
            <span>{hasActiveFilter ? `找到 ${items.length} 个结果` : `共 ${items.length} 个教程`}</span>
            {refreshing ? (
              <span className="list-refreshing">
                <Spinner size={14} /> 正在刷新…
              </span>
            ) : null}
          </div>
          <div className="card-grid">
            {items.map((item) => (
              <TutorialCard
                key={item.id}
                summary={item}
                trash={trash}
                busy={busy}
                onOpen={() => navigate(`/editor/${item.id}`)}
                onRename={() => {
                  setRenameTarget(item);
                  setRenameText(item.title);
                  setModalError(null);
                }}
                onDelete={() => {
                  setDeleteTarget(item);
                  setModalError(null);
                }}
                onRestore={() => void restoreItem(item)}
                onPurge={() => {
                  setPurgeTarget(item);
                  setPurgeText('');
                  setModalError(null);
                }}
              />
            ))}
          </div>
        </>
      )}

      {!trash && samples.length > 0 && !hasActiveFilter ? (
        <section className="samples-panel" aria-label="内置示例">
          <div className="samples-head">
            <div>
              <h2>
                <Sparkles size={17} aria-hidden="true" />
                内置示例
              </h2>
              <p>两个示例都包含截图、富文本格式与阶段状态，适合演示和验收测试。</p>
            </div>
            <button
              type="button"
              className="btn soft"
              disabled={loadingSamples}
              onClick={() => void loadSamples()}
            >
              {loadingSamples ? <Spinner size={15} /> : <Sparkles size={15} aria-hidden="true" />}
              一键加载全部示例
            </button>
          </div>
          {sampleError ? <ErrorBanner message={sampleError} /> : null}
          <div className="samples-list">
            {samples.map((sample) => (
              <div className="sample-row" key={sample.key}>
                <div className="sample-row-main">
                  <strong>{sample.title}</strong>
                  <span>{sample.summary}</span>
                </div>
                <span className="sample-steps">{sample.stepCount} 步</span>
                <span className={`chip ${sample.loadedUnmodified ? 'sample-loaded' : 'draft'}`}>
                  {sample.loadedUnmodified ? '已加载（未修改）' : '未加载'}
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Modal
        open={renameTarget !== null}
        title="重命名教程"
        onClose={closeModals}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={closeModals} disabled={busy}>
              取消
            </button>
            <button type="button" className="btn primary" onClick={() => void submitRename()} disabled={busy}>
              {busy ? <Spinner size={15} /> : null}
              保存
            </button>
          </>
        }
      >
        <label className="field">
          <span>教程标题</span>
          <input
            value={renameText}
            maxLength={80}
            autoFocus
            onChange={(event) => setRenameText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submitRename();
            }}
            placeholder="输入教程标题"
          />
          <small>{renameText.trim().length}/80</small>
        </label>
        {modalError ? <ErrorBanner message={modalError} /> : null}
      </Modal>

      <Modal
        open={deleteTarget !== null}
        title="移入回收站"
        onClose={closeModals}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={closeModals} disabled={busy}>
              取消
            </button>
            <button type="button" className="btn danger" onClick={() => void submitDelete()} disabled={busy}>
              {busy ? <Spinner size={15} /> : null}
              移入回收站
            </button>
          </>
        }
      >
        <p className="modal-text">
          确定把「{deleteTarget?.title}」移入回收站吗？之后可以随时恢复；回收站里的教程不会出现在教程库中。
        </p>
        {modalError ? <ErrorBanner message={modalError} /> : null}
      </Modal>

      <Modal
        open={purgeTarget !== null}
        title="彻底删除教程"
        onClose={closeModals}
        footer={
          <>
            <button type="button" className="btn ghost" onClick={closeModals} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => void submitPurge()}
              disabled={busy || purgeText !== '彻底删除'}
            >
              {busy ? <Spinner size={15} /> : null}
              彻底删除
            </button>
          </>
        }
      >
        <div className="danger-note">此操作不可撤销：教程的标题、步骤、标注与本地截图都会被清理。</div>
        <label className="field">
          <span>
            请输入 <b>彻底删除</b> 以确认
          </span>
          <input
            value={purgeText}
            autoFocus
            onChange={(event) => setPurgeText(event.target.value)}
            placeholder="彻底删除"
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submitPurge();
            }}
          />
        </label>
        {modalError ? <ErrorBanner message={modalError} /> : null}
      </Modal>
    </section>
  );
}
