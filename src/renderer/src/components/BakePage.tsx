import { useEffect } from 'react';
import { drawAnnotation } from '@shared/render/annotation';
import type { AnnotationJson } from '@shared/schemas/annotation';
import type { BakeRequest, BakeResponse } from '@shared/types';
import { api } from '../api';

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('截图数据无法解码。'));
    image.src = dataUrl;
  });
}

async function bakeToPng(request: BakeRequest): Promise<BakeResponse> {
  try {
    const image = await loadImage(request.dataUrl);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) {
      return { id: request.id, ok: false, error: '截图尺寸无效，无法烘焙。' };
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { id: request.id, ok: false, error: '当前环境无法创建 2D 画布。' };
    }
    // 标注坐标始终以原图像素为基准；image 字段以实际 PNG 尺寸为准，避免旧数据缺尺寸时画出空白。
    const annotation: AnnotationJson = { ...request.annotation, image: { width, height } };
    drawAnnotation(ctx, image, annotation);
    const dataUrl = canvas.toDataURL('image/png');
    return { id: request.id, ok: true, dataUrl, width, height };
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : '标注烘焙失败。',
    };
  }
}

/**
 * 隐藏导出窗口专用路由（#/bake）：不显示界面，只接收主进程发来的单张截图与标注 JSON，
 * 用与编辑器预览相同的 drawAnnotation 绘制，返回烘焙后的 PNG data URL。
 */
export function BakePage(): null {
  useEffect(() => {
    let alive = true;
    const off = api.bake.onRequest((request) => {
      if (!alive) return;
      void bakeToPng(request).then((response) => {
        if (alive) api.bake.respond(response);
      });
    });
    api.bake.ready();
    return () => {
      alive = false;
      off();
    };
  }, []);
  return null;
}
