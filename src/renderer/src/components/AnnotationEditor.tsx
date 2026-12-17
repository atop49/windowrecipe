import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type Konva from 'konva';
import { Arrow, Circle, Group, Image as KonvaImage, Layer, Line, Rect, Stage, Text } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import { ArrowUpRight, EyeOff, Lock, Minus, MousePointer2, Square, Trash2, Type, Unlock } from 'lucide-react';
import type { AnnotationJson, AnnotationShape, MosaicShape } from '@shared/types';
import { MAX_ANNOTATION_SHAPES } from '@shared/constants';

export type AnnotationTool = 'select' | 'line' | 'arrow' | 'rect' | 'text' | 'mosaic';

interface AnnotationEditorProps {
  annotation: AnnotationJson;
  imageUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  onChange: (annotation: AnnotationJson) => void;
  onImageResolved?: (width: number, height: number) => void;
  disabled?: boolean;
}

const TOOLS: Array<{ id: AnnotationTool; label: string; icon: ReactNode }> = [
  { id: 'select', label: '选择', icon: <MousePointer2 size={14} aria-hidden="true" /> },
  { id: 'line', label: '划线', icon: <Minus size={15} aria-hidden="true" /> },
  { id: 'arrow', label: '箭头', icon: <ArrowUpRight size={15} aria-hidden="true" /> },
  { id: 'rect', label: '矩形', icon: <Square size={14} aria-hidden="true" /> },
  { id: 'text', label: '文字', icon: <Type size={15} aria-hidden="true" /> },
  { id: 'mosaic', label: '马赛克', icon: <EyeOff size={15} aria-hidden="true" /> },
];

const STROKE_COLORS = ['#E4572E', '#0F766E', '#2563EB', '#111827', '#F59E0B'];
const STROKE_WIDTHS = [2, 4, 6];
const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';
const defaultStroke = STROKE_COLORS[0]!;

function newShapeId(): string {
  const suffix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `shp_${suffix}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function distance(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x2 - x1, y2 - y1);
}

function shapeBounds(shape: AnnotationShape): { x: number; y: number; width: number; height: number } {
  if (shape.type === 'arrow' || shape.type === 'line') {
    const [x1, y1, x2, y2] = shape.points;
    return {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      height: Math.abs(y2 - y1),
    };
  }
  if (shape.type === 'text') {
    const width = Math.max(40, Math.min(360, shape.text.length * shape.fontSize));
    return { x: shape.x, y: shape.y, width, height: shape.fontSize * 1.4 };
  }
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
}

function loadImage(url: string | null): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const image = new window.Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

function MosaicBlock({ shape, image }: { shape: MosaicShape; image: HTMLImageElement | null }): ReactNode {
  const canvas = useMemo(() => {
    if (shape.variant === 'solid' || !image) return null;
    const outWidth = Math.max(1, Math.round(shape.width));
    const outHeight = Math.max(1, Math.round(shape.height));
    const cols = Math.max(1, Math.floor(shape.width / shape.blockSize));
    const rows = Math.max(1, Math.floor(shape.height / shape.blockSize));
    const small = document.createElement('canvas');
    small.width = cols;
    small.height = rows;
    const smallCtx = small.getContext('2d');
    const out = document.createElement('canvas');
    out.width = outWidth;
    out.height = outHeight;
    const outCtx = out.getContext('2d');
    if (!smallCtx || !outCtx) return null;
    try {
      smallCtx.drawImage(
        image,
        Math.max(0, shape.x),
        Math.max(0, shape.y),
        Math.max(1, shape.width),
        Math.max(1, shape.height),
        0,
        0,
        cols,
        rows,
      );
      outCtx.imageSmoothingEnabled = false;
      outCtx.drawImage(small, 0, 0, cols, rows, 0, 0, outWidth, outHeight);
      return out;
    } catch {
      return null;
    }
  }, [image, shape.x, shape.y, shape.width, shape.height, shape.blockSize, shape.variant]);

  if (shape.variant === 'solid' || !canvas) {
    return (
      <Rect
        x={shape.x}
        y={shape.y}
        width={shape.width}
        height={shape.height}
        fill={shape.color ?? '#111827'}
      />
    );
  }
  return (
    <KonvaImage
      image={canvas}
      x={shape.x}
      y={shape.y}
      width={shape.width}
      height={shape.height}
      listening={false}
    />
  );
}

export function AnnotationEditor({
  annotation,
  imageUrl,
  imageWidth,
  imageHeight,
  onChange,
  onImageResolved,
  disabled = false,
}: AnnotationEditorProps): ReactNode {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [containerWidth, setContainerWidth] = useState(720);
  const [tool, setTool] = useState<AnnotationTool>('select');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AnnotationShape | null>(null);
  const [strokeColor, setStrokeColor] = useState(defaultStroke);
  const [strokeWidth, setStrokeWidth] = useState(4);
  const [textPoint, setTextPoint] = useState<{ x: number; y: number } | null>(null);
  const [textValue, setTextValue] = useState('');

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setDraft(null);
      setTextPoint(null);
      setTextValue('');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setImage(null);
    setImageFailed(false);
    void loadImage(imageUrl).then((loaded) => {
      if (cancelled) return;
      if (!loaded) {
        if (imageUrl) setImageFailed(true);
        return;
      }
      setImage(loaded);
      if (imageWidth === null || imageHeight === null) {
        onImageResolved?.(loaded.naturalWidth, loaded.naturalHeight);
      }
    });
    return () => {
      cancelled = true;
    };
    // onImageResolved 只在缺少宽高时作为兜底回调，避免因父组件内联函数导致反复加载图片。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageUrl, imageWidth, imageHeight]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return undefined;
    const measure = (): void => {
      const width = Math.floor(node.clientWidth);
      if (width > 0) setContainerWidth(width);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const width = imageWidth ?? image?.naturalWidth ?? 0;
  const height = imageHeight ?? image?.naturalHeight ?? 0;
  const MAX_HEIGHT = 520;
  const scale = width > 0 && height > 0 ? Math.min(containerWidth / width, MAX_HEIGHT / height, 2) : 1;
  const stageWidth = Math.max(1, Math.round(width * scale));
  const stageHeight = Math.max(1, Math.round(height * scale));

  // 选中项不存在（删除/撤销/切换步骤）时清掉选择。
  useEffect(() => {
    if (selectedId && !annotation.shapes.some((shape) => shape.id === selectedId)) setSelectedId(null);
  }, [annotation.shapes, selectedId]);

  const toImagePoint = (): { x: number; y: number } | null => {
    const pointer = stageRef.current?.getPointerPosition();
    if (!pointer || scale <= 0) return null;
    return {
      x: clamp(pointer.x / scale, 0, width),
      y: clamp(pointer.y / scale, 0, height),
    };
  };

  const updateShape = (id: string, updater: (shape: AnnotationShape) => AnnotationShape): void => {
    onChange({
      ...annotation,
      image: width > 0 && height > 0 ? { width, height } : annotation.image,
      shapes: annotation.shapes.map((shape) => (shape.id === id ? updater(shape) : shape)),
    });
  };

  const commitShape = (shape: AnnotationShape): void => {
    if (annotation.shapes.length >= MAX_ANNOTATION_SHAPES) return;
    onChange({
      ...annotation,
      image: width > 0 && height > 0 ? { width, height } : annotation.image,
      shapes: [...annotation.shapes, shape],
    });
    setSelectedId(shape.id);
    setDraft(null);
    setTool('select');
  };

  const deleteSelected = (): void => {
    if (!selectedId || disabled) return;
    const target = annotation.shapes.find((shape) => shape.id === selectedId);
    if (!target || target.locked) return;
    onChange({ ...annotation, shapes: annotation.shapes.filter((shape) => shape.id !== selectedId) });
    setSelectedId(null);
  };

  const toggleLock = (): void => {
    if (!selectedId || disabled) return;
    updateShape(selectedId, (shape) => ({ ...shape, locked: !shape.locked }));
  };

  const handlePointerDown = (event: KonvaEventObject<MouseEvent>): void => {
    if (disabled || !image) return;
    if (tool === 'select') {
      if (event.target === event.target.getStage()) setSelectedId(null);
      return;
    }
    const point = toImagePoint();
    if (!point) return;
    if (tool === 'text') {
      setTextPoint(point);
      setTextValue('');
      return;
    }
    const id = newShapeId();
    if (tool === 'line' || tool === 'arrow') {
      setDraft({
        id,
        type: tool,
        points: [point.x, point.y, point.x, point.y],
        stroke: strokeColor,
        strokeWidth,
      });
    } else if (tool === 'rect') {
      setDraft({
        id,
        type: 'rect',
        x: point.x,
        y: point.y,
        width: 0,
        height: 0,
        stroke: strokeColor,
        strokeWidth,
        fill: null,
      });
    } else {
      setDraft({
        id,
        type: 'mosaic',
        variant: 'pixelated',
        x: point.x,
        y: point.y,
        width: 0,
        height: 0,
        blockSize: 16,
        color: '#111827',
      });
    }
  };

  const handlePointerMove = (): void => {
    if (!draft) return;
    const point = toImagePoint();
    if (!point) return;
    if (draft.type === 'line' || draft.type === 'arrow') {
      setDraft({ ...draft, points: [draft.points[0], draft.points[1], point.x, point.y] });
    } else if (draft.type === 'rect' || draft.type === 'mosaic') {
      // 保持正的宽高，同时支持向左上拖动绘制。
      const x = Math.min(draft.x, point.x);
      const y = Math.min(draft.y, point.y);
      const right = Math.max(draft.x, point.x);
      const bottom = Math.max(draft.y, point.y);
      setDraft({ ...draft, x, y, width: right - x, height: bottom - y });
    }
  };

  const handlePointerUp = (): void => {
    if (!draft) return;
    if (draft.type === 'line' || draft.type === 'arrow') {
      if (distance(draft.points[0], draft.points[1], draft.points[2], draft.points[3]) < 8) {
        setDraft(null);
        return;
      }
      commitShape(draft);
      return;
    }
    if (draft.type !== 'rect' && draft.type !== 'mosaic') {
      setDraft(null);
      return;
    }
    if (draft.width < 8 || draft.height < 8) {
      setDraft(null);
      return;
    }
    commitShape(draft);
  };

  const submitText = (): void => {
    if (!textPoint) return;
    const text = textValue.trim();
    if (!text) {
      setTextPoint(null);
      return;
    }
    commitShape({
      id: newShapeId(),
      type: 'text',
      x: clamp(textPoint.x, 0, Math.max(0, width - 20)),
      y: clamp(textPoint.y, 0, Math.max(0, height - 20)),
      text: text.slice(0, 200),
      color: strokeColor,
      fontSize: 22,
    });
    setTextPoint(null);
    setTextValue('');
  };

  const cancelText = (): void => {
    setTextPoint(null);
    setTextValue('');
  };

  const selected = annotation.shapes.find((shape) => shape.id === selectedId) ?? null;
  const interactive = tool === 'select' && !disabled;
  const previewShapes = draft ? [...annotation.shapes, draft] : annotation.shapes;

  const renderShape = (shape: AnnotationShape): ReactNode => {
    const listening = interactive && !shape.locked && shape.id !== selectedId;
    if (shape.type === 'rect') {
      return (
        <Rect
          key={shape.id}
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          stroke={shape.stroke}
          strokeWidth={shape.strokeWidth}
          fill={shape.fill ?? undefined}
          cornerRadius={2}
          listening={listening}
          draggable={interactive && !shape.locked}
          onClick={() => setSelectedId(shape.id)}
          onDragMove={(event) => {
            const node = event.target;
            let dx = node.x() - shape.x;
            let dy = node.y() - shape.y;
            dx = clamp(dx, -shape.x, Math.max(0, width - shape.x - shape.width));
            dy = clamp(dy, -shape.y, Math.max(0, height - shape.y - shape.height));
            updateShape(shape.id, (current) =>
              current.type === 'rect' ? { ...current, x: shape.x + dx, y: shape.y + dy } : current,
            );
          }}
          onMouseEnter={(event) => {
            const container = event.target.getStage()?.container();
            if (container) container.style.cursor = 'move';
          }}
          onMouseLeave={(event) => {
            const container = event.target.getStage()?.container();
            if (container) container.style.cursor = '';
          }}
        />
      );
    }
    if (shape.type === 'mosaic') {
      return (
        <Group
          key={shape.id}
          x={shape.x}
          y={shape.y}
          listening={listening}
          draggable={interactive && !shape.locked}
          onClick={() => setSelectedId(shape.id)}
          onDragMove={(event) => {
            const node = event.target;
            let dx = node.x() - shape.x;
            let dy = node.y() - shape.y;
            dx = clamp(dx, -shape.x, Math.max(0, width - shape.x - shape.width));
            dy = clamp(dy, -shape.y, Math.max(0, height - shape.y - shape.height));
            node.position({ x: shape.x + dx, y: shape.y + dy });
            updateShape(shape.id, (current) =>
              current.type === 'mosaic' ? { ...current, x: shape.x + dx, y: shape.y + dy } : current,
            );
          }}
        >
          <Rect x={0} y={0} width={shape.width} height={shape.height} fill="transparent" />
          <Group x={-shape.x} y={-shape.y}>
            <MosaicBlock shape={shape} image={image} />
          </Group>
        </Group>
      );
    }
    if (shape.type === 'line') {
      return (
        <Line
          key={shape.id}
          points={shape.points}
          stroke={shape.stroke}
          strokeWidth={shape.strokeWidth}
          lineCap="round"
          hitStrokeWidth={16}
          listening={listening}
          onClick={() => setSelectedId(shape.id)}
        />
      );
    }
    if (shape.type === 'arrow') {
      return (
        <Arrow
          key={shape.id}
          points={shape.points}
          stroke={shape.stroke}
          fill={shape.stroke}
          strokeWidth={shape.strokeWidth}
          pointerLength={Math.max(10, shape.strokeWidth * 3)}
          pointerWidth={Math.max(10, shape.strokeWidth * 3)}
          hitStrokeWidth={16}
          listening={listening}
          onClick={() => setSelectedId(shape.id)}
        />
      );
    }
    return (
      <Text
        key={shape.id}
        x={shape.x}
        y={shape.y}
        text={shape.text}
        fill={shape.color}
        fontSize={shape.fontSize}
        fontFamily={FONT_FAMILY}
        fontStyle="600"
        listening={listening}
        draggable={interactive && !shape.locked}
        onClick={() => setSelectedId(shape.id)}
        onDragMove={(event) => {
          const node = event.target;
          let dx = node.x() - shape.x;
          let dy = node.y() - shape.y;
          dx = clamp(
            dx,
            -shape.x,
            Math.max(0, width - shape.x - Math.min(width, shape.text.length * shape.fontSize)),
          );
          dy = clamp(dy, -shape.y, Math.max(0, height - shape.y - shape.fontSize));
          node.position({ x: shape.x + dx, y: shape.y + dy });
          updateShape(shape.id, (current) =>
            current.type === 'text' ? { ...current, x: shape.x + dx, y: shape.y + dy } : current,
          );
        }}
      />
    );
  };

  return (
    <div className="annotator">
      <div className="anno-toolbar" role="toolbar" aria-label="图片标注工具">
        <div className="anno-tool-group">
          {TOOLS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`anno-tool${tool === item.id ? ' active' : ''}`}
              aria-label={`${item.label}工具`}
              aria-pressed={tool === item.id}
              title={item.label}
              disabled={disabled || !image}
              onClick={() => {
                setTool(item.id);
                if (item.id !== 'select') setSelectedId(null);
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        <div className="anno-tool-group anno-style-group" aria-label="标注样式">
          {STROKE_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              className={`color-dot${strokeColor === color ? ' active' : ''}`}
              aria-label={`标注颜色 ${color}`}
              title={color}
              style={{ backgroundColor: color }}
              disabled={disabled || !image}
              onClick={() => setStrokeColor(color)}
            />
          ))}
          <select
            className="anno-stroke-select"
            aria-label="线条粗细"
            value={strokeWidth}
            disabled={disabled || !image}
            onChange={(event) => setStrokeWidth(Number(event.target.value))}
          >
            {STROKE_WIDTHS.map((value) => (
              <option key={value} value={value}>
                {value}px
              </option>
            ))}
          </select>
          {selected ? (
            <>
              <button
                type="button"
                className="btn ghost small"
                disabled={disabled}
                onClick={toggleLock}
                title="锁定后不可移动、缩放或删除"
              >
                {selected.locked ? (
                  <Unlock size={14} aria-hidden="true" />
                ) : (
                  <Lock size={14} aria-hidden="true" />
                )}
                {selected.locked ? '解锁' : '锁定'}
              </button>
              <button
                type="button"
                className="btn ghost small danger"
                disabled={disabled || selected.locked}
                onClick={deleteSelected}
              >
                <Trash2 size={14} aria-hidden="true" />
                删除标注
              </button>
            </>
          ) : null}
        </div>
      </div>

      {!imageUrl || imageFailed ? (
        <div className="anno-empty">这一步没有可编辑的截图。</div>
      ) : (
        <div className="anno-stage-wrap" ref={containerRef}>
          {!image ? (
            <div className="anno-empty">正在加载截图…</div>
          ) : (
            <Stage
              ref={stageRef}
              width={stageWidth}
              height={stageHeight}
              className={`anno-stage tool-${tool}`}
              onMouseDown={handlePointerDown}
              onMouseMove={handlePointerMove}
              onMouseUp={handlePointerUp}
              onMouseLeave={handlePointerUp}
            >
              <Layer scaleX={scale} scaleY={scale}>
                <KonvaImage image={image} x={0} y={0} width={width} height={height} listening={false} />
                {previewShapes.map((shape) => renderShape(shape))}

                {selected && interactive ? (
                  <>
                    {selected.locked ? (
                      <Rect
                        x={shapeBounds(selected).x}
                        y={shapeBounds(selected).y}
                        width={shapeBounds(selected).width}
                        height={shapeBounds(selected).height}
                        stroke="#6B7280"
                        strokeWidth={1.5}
                        dash={[6, 4]}
                        listening={false}
                      />
                    ) : null}
                    {!selected.locked && (selected.type === 'rect' || selected.type === 'mosaic') ? (
                      <>
                        <Circle
                          x={selected.x + selected.width}
                          y={selected.y + selected.height}
                          radius={7}
                          fill="#FFFFFF"
                          stroke="#0F766E"
                          strokeWidth={2}
                          draggable
                          onDragMove={(event) => {
                            const node = event.target;
                            const right = clamp(node.x(), selected.x + 8, width);
                            const bottom = clamp(node.y(), selected.y + 8, height);
                            node.position({ x: right, y: bottom });
                            updateShape(selected.id, (current) =>
                              current.type === 'rect' || current.type === 'mosaic'
                                ? { ...current, width: right - selected.x, height: bottom - selected.y }
                                : current,
                            );
                          }}
                        />
                        <Circle
                          x={selected.x}
                          y={selected.y}
                          radius={7}
                          fill="#FFFFFF"
                          stroke="#0F766E"
                          strokeWidth={2}
                          draggable
                          onDragMove={(event) => {
                            const node = event.target;
                            const right = selected.x + selected.width;
                            const bottom = selected.y + selected.height;
                            const nextX = clamp(node.x(), 0, right - 8);
                            const nextY = clamp(node.y(), 0, bottom - 8);
                            node.position({ x: nextX, y: nextY });
                            updateShape(selected.id, (current) =>
                              current.type === 'rect' || current.type === 'mosaic'
                                ? {
                                    ...current,
                                    x: nextX,
                                    y: nextY,
                                    width: right - nextX,
                                    height: bottom - nextY,
                                  }
                                : current,
                            );
                          }}
                        />
                      </>
                    ) : null}
                    {!selected.locked && (selected.type === 'line' || selected.type === 'arrow') ? (
                      <>
                        <Circle
                          x={selected.points[0]}
                          y={selected.points[1]}
                          radius={7}
                          fill="#FFFFFF"
                          stroke="#0F766E"
                          strokeWidth={2}
                          draggable
                          onDragMove={(event) => {
                            const node = event.target;
                            const x = clamp(node.x(), 0, width);
                            const y = clamp(node.y(), 0, height);
                            node.position({ x, y });
                            updateShape(selected.id, (current) =>
                              current.type === 'line' || current.type === 'arrow'
                                ? { ...current, points: [x, y, current.points[2], current.points[3]] }
                                : current,
                            );
                          }}
                        />
                        <Circle
                          x={selected.points[2]}
                          y={selected.points[3]}
                          radius={7}
                          fill="#FFFFFF"
                          stroke="#0F766E"
                          strokeWidth={2}
                          draggable
                          onDragMove={(event) => {
                            const node = event.target;
                            const x = clamp(node.x(), 0, width);
                            const y = clamp(node.y(), 0, height);
                            node.position({ x, y });
                            updateShape(selected.id, (current) =>
                              current.type === 'line' || current.type === 'arrow'
                                ? { ...current, points: [current.points[0], current.points[1], x, y] }
                                : current,
                            );
                          }}
                        />
                      </>
                    ) : null}
                  </>
                ) : null}
              </Layer>
            </Stage>
          )}
          {textPoint ? (
            <div className="anno-text-popover" role="dialog" aria-label="添加文字标注">
              <input
                autoFocus
                value={textValue}
                maxLength={200}
                aria-label="文字标注内容"
                placeholder="输入要叠加在图片上的文字"
                onChange={(event) => setTextValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    submitText();
                  }
                  if (event.key === 'Escape') cancelText();
                }}
              />
              <button type="button" className="btn primary small" onClick={submitText}>
                添加
              </button>
              <button type="button" className="btn ghost small" onClick={cancelText}>
                取消
              </button>
            </div>
          ) : null}
        </div>
      )}
      <p className="anno-hint">
        {tool === 'select'
          ? '在图片上点选标注，拖动移动到合适位置；选中后可拖动端点/角点调整大小或切换锁定。'
          : tool === 'text'
            ? '点击图片位置，然后输入文字并回车。'
            : tool === 'mosaic'
              ? '在敏感信息上拖出矩形区域，生成不透明马赛克；导出时会烘焙进图片。'
              : '在图片上按住鼠标拖动绘制；Esc 可取消进行中的绘制。'}
        <span className="muted"> · 标注坐标以原图像素存储</span>
      </p>
    </div>
  );
}
