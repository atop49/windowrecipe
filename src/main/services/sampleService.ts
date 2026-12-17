import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { DataPaths } from '../paths';
import type { TutorialRepository } from '../db/tutorialRepository';
import type { StepRepository } from '../db/stepRepository';
import type { SessionRepository } from '../db/sessionRepository';
import type { Db } from '../db/connection';
import { newId } from '../db/ids';
import {
  actionTypeSchema,
  aiStateSchema,
  buildStep,
  sensitiveReviewSchema,
  textSourceSchema,
  workflowStateSchema,
  type Step,
} from '../../shared/schemas/step';
import { titleSourceSchema, type SampleLoadResult, type SampleMeta } from '../../shared/schemas/tutorial';
import { annotationJsonSchema } from '../../shared/schemas/annotation';
import { stepContextSchema } from '../../shared/schemas/context';
import { richTextDocSchema } from '../../shared/schemas/richText';
import { richTextToPlain } from '../../shared/richText/plain';

const sampleStepFileSchema = z.object({
  actionType: actionTypeSchema,
  title: z.string().min(1).max(80),
  richText: richTextDocSchema,
  screenshot: z.string().regex(/^[A-Za-z0-9._-]+\.(png|jpg|jpeg)$/),
  annotation: annotationJsonSchema,
  workflowState: workflowStateSchema,
  aiState: aiStateSchema,
  textSource: textSourceSchema,
  sensitiveReview: sensitiveReviewSchema,
  context: stepContextSchema,
});

const sampleDefinitionSchema = z.object({
  key: z.string().regex(/^[a-z0-9-]{2,32}$/),
  version: z.number().int().positive(),
  title: z.string().min(1).max(80),
  titleSource: titleSourceSchema,
  summary: z.string().max(300),
  summarySource: titleSourceSchema,
  steps: z.array(sampleStepFileSchema).min(1).max(200),
});

type SampleDefinition = z.infer<typeof sampleDefinitionSchema>;

interface LoadedSample {
  definition: SampleDefinition;
  jsonPath: string;
}

const SAMPLE_FILES = ['python-env.json', 'excel-rename.json'] as const;

export class SampleService {
  constructor(
    private readonly db: Db,
    private readonly paths: DataPaths,
    private readonly builtinSamplesDir: string,
    private readonly tutorials: TutorialRepository,
    private readonly steps: StepRepository,
    private readonly sessions: SessionRepository,
    private readonly now: () => number = Date.now,
  ) {}

  private loadedSamples(): LoadedSample[] {
    return SAMPLE_FILES.map((file) => {
      const jsonPath = join(this.builtinSamplesDir, file);
      const parsed = JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown;
      const definition = sampleDefinitionSchema.parse(parsed);
      if (`${definition.key}.json` !== file) {
        throw new Error(`示例定义 ${file} 的 key 与文件名不一致`);
      }
      return { definition, jsonPath };
    });
  }

  list(): SampleMeta[] {
    const existing = this.existingSampleCopies(
      new Map(this.loadedSamples().map((item) => [item.definition.key, item.definition])),
    );
    return this.loadedSamples().map(({ definition }) => ({
      key: definition.key,
      title: definition.title,
      summary: definition.summary,
      stepCount: definition.steps.length,
      loadedUnmodified: existing.some((copy) => copy.key === definition.key && copy.unmodified),
    }));
  }

  /** 一键加载一个示例：若存在未修改的副本则直接复用，否则创建新副本；绝不覆盖人工修改过的示例。 */
  load(key: string): SampleLoadResult {
    const samples = this.loadedSamples();
    const loaded = samples.find((item) => item.definition.key === key);
    if (!loaded) throw new Error(`未知示例：${key}`);
    const existing = this.existingSampleCopies(
      new Map(samples.map((item) => [item.definition.key, item.definition])),
    );
    const reusable = existing.find((copy) => copy.key === key && copy.unmodified);
    if (reusable) {
      return { tutorialIds: [reusable.id], created: 0, opened: 1 };
    }
    const id = this.createSampleCopy(loaded.definition);
    return { tutorialIds: [id], created: 1, opened: 0 };
  }

  /**
   * 一键加载全部内置示例。已存在未修改副本时复用，不重复创建；
   * 不覆盖用户改过的示例副本。
   */
  loadAll(): SampleLoadResult {
    const keys = this.list().map((item) => item.key);
    const result: SampleLoadResult = { tutorialIds: [], created: 0, opened: 0 };
    for (const key of keys) {
      const loaded = this.load(key);
      result.tutorialIds.push(...loaded.tutorialIds);
      result.created += loaded.created;
      result.opened += loaded.opened;
    }
    return result;
  }

  private existingSampleCopies(
    definitions: Map<string, SampleDefinition>,
  ): Array<{ id: string; key: string; unmodified: boolean }> {
    const result: Array<{ id: string; key: string; unmodified: boolean }> = [];
    for (const summary of this.tutorials.list('library', 'all')) {
      if (!summary.isSample) continue;
      const steps = this.steps.listActive(summary.id);
      const key = steps[0]?.context.sampleKey;
      if (!key) continue;
      const definition = definitions.get(key);
      if (!definition) continue;
      result.push({
        id: summary.id,
        key,
        unmodified: this.isUnmodified(summary.title, summary.summary, steps, definition),
      });
    }
    return result;
  }

  private isUnmodified(
    tutorialTitle: string,
    tutorialSummary: string,
    steps: Step[],
    definition: SampleDefinition,
  ): boolean {
    if (tutorialTitle !== definition.title || tutorialSummary !== definition.summary) return false;
    if (steps.length !== definition.steps.length) return false;
    for (let index = 0; index < steps.length; index += 1) {
      const expected = this.expectedStepFields(definition.steps[index]!, definition.key);
      const actual = steps[index]!;
      const comparable: Partial<Step> = {
        actionType: actual.actionType,
        title: actual.title,
        richText: actual.richText,
        plainText: actual.plainText,
        screenshotPath: actual.screenshotPath,
        imageWidth: actual.imageWidth,
        imageHeight: actual.imageHeight,
        annotation: actual.annotation,
        workflowState: actual.workflowState,
        aiState: actual.aiState,
        textSource: actual.textSource,
        sensitiveReview: actual.sensitiveReview,
        context: actual.context,
      };
      if (!isDeepStrictEqual(comparable, expected)) return false;
    }
    return true;
  }

  private expectedStepFields(fileStep: SampleDefinition['steps'][number], sampleKey: string) {
    return {
      actionType: fileStep.actionType,
      title: fileStep.title,
      richText: fileStep.richText,
      plainText: richTextToPlain(fileStep.richText),
      screenshotPath: `samples/${fileStep.screenshot}`,
      imageWidth: fileStep.annotation.image?.width ?? null,
      imageHeight: fileStep.annotation.image?.height ?? null,
      annotation: fileStep.annotation,
      workflowState: fileStep.workflowState,
      aiState: fileStep.aiState,
      textSource: fileStep.textSource,
      sensitiveReview: fileStep.sensitiveReview,
      context: { ...fileStep.context, sampleKey },
    };
  }

  private createSampleCopy(definition: SampleDefinition): string {
    // 复制预置截图到 <userData>/assets/samples/（仅当不存在时），供所有示例副本共享只读资产。
    mkdirSync(this.paths.samplesAssetsDir, { recursive: true });
    for (const fileStep of definition.steps) {
      const source = join(this.builtinSamplesDir, fileStep.screenshot);
      const target = join(this.paths.samplesAssetsDir, basename(fileStep.screenshot));
      if (!existsSync(target)) copyFileSync(source, target);
    }

    const now = this.now();
    const tutorialId = newId('tut');
    const sessionId = newId('ses');
    const steps = definition.steps.map((fileStep, index) => {
      const expected = this.expectedStepFields(fileStep, definition.key);
      if (!expected.imageWidth || !expected.imageHeight) {
        throw new Error(`示例步骤缺少图片尺寸：${definition.key} #${index + 1}`);
      }
      return buildStep({
        id: newId('stp'),
        tutorialId,
        sessionId,
        orderIndex: index,
        actionType: expected.actionType,
        title: expected.title,
        richText: expected.richText,
        plainText: expected.plainText,
        screenshotPath: expected.screenshotPath,
        imageWidth: expected.imageWidth,
        imageHeight: expected.imageHeight,
        annotation: expected.annotation,
        context: expected.context,
        workflowState: expected.workflowState,
        aiState: expected.aiState,
        textSource: expected.textSource,
        sensitiveReview: expected.sensitiveReview,
        createdAt: now + index,
        updatedAt: now + index,
      });
    });

    const write = this.db.transaction(() => {
      this.tutorials.insert({
        id: tutorialId,
        title: definition.title,
        titleSource: definition.titleSource,
        summary: definition.summary,
        summarySource: definition.summarySource,
        createdAt: now,
        updatedAt: now + steps.length,
        lastExportAt: null,
        deletedAt: null,
        isSample: true,
      });
      this.sessions.insert({
        id: sessionId,
        tutorialId,
        status: 'stopped',
        startedAt: now,
        meta: { sampleKey: definition.key, sampleVersion: definition.version },
      });
      this.sessions.finish({
        id: sessionId,
        status: 'stopped',
        endedAt: now + steps.length,
        durationMs: steps.length,
        eventCount: steps.length,
        meta: { sampleKey: definition.key, sampleVersion: definition.version },
      });
      this.steps.insertMany(steps);
    });
    write.immediate();
    return tutorialId;
  }
}
