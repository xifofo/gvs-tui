/** 续集登记的防拆版：上报前按成品版本名二次核对，被续集闸门拦下后可改投已有版本或确认新建，网盘文件不重传。 */
import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PlutoFishConnection } from './connection.ts'
import { PublicationWorker } from './publication-worker.ts'
import { PublisherError } from './retry.ts'
import type { PublicationDraft } from './publication-types.ts'
import type { OSSFactory } from './oss-upload.ts'

type Report = { releaseTarget: { existingReleaseId?: string; forceNew?: boolean } }

async function fixture(items: Array<{ id: string; name: string }>) {
  const directory = mkdtempSync(join(tmpdir(), 'publisher-split-'))
  const path = join(directory, 'E13.mkv'), data = Buffer.alloc(512, 3)
  writeFileSync(path, data)
  const sourceAccount = { id: 'source', alias: 'source', name: 'Source' }
  const connection = new PlutoFishConnection({ load: () => ({ url: 'https://example.com', key: 'offline' }),
    verify: async () => ({ id: 'pub', name: 'Pub', kind: 'publisher', sourceAccount }) })
  await connection.verify()
  const draft: PublicationDraft = { schemaVersion: 1, binding: { url: 'https://example.com', publisherId: 'pub', sourceAccount },
    fileKey: `gvs-f1:${'2'.repeat(64)}`, releaseKey: 'release-13', workTarget: { mediaType: 'tv', tmdbId: '123', category: 'tv' },
    title: 'Test', categoryLabel: 'TV', kind: 'video', output: path, updatedAt: '', seasonNumber: 1, episodeNumber: 13,
    version: { name: 'S01.1080p.YOUKU.WEB-DL.AVC-GVS', resolution: '1080p', dynamicRange: 'SDR' },
    measured: { file: { size: data.length }, media: { status: 'probed', width: 1920, height: 1080, codec: 'h264', dynamicRange: 'SDR' } } }
  const reports: Report[] = []
  let queries = 0, guard = true, view = draft
  connection.request = async <T>(_binding: unknown, route: string, body: unknown): Promise<T> => {
    const input = body as { action?: string }
    if (route === 'range-proofs/pending') return { jobs: [] } as T
    if (route === 'tasks/report') return { outcome: 'applied' } as T
    if (route === 'files/ed2k') return { accepted: true } as T
    if (route === 'releases/query') {
      queries++
      return { items: items.map(item => ({ ...item, resolution: '1080p', dynamicRange: 'SDR', status: 'published', latestEpisode: 12 })),
        total: items.length, page: 1, pageSize: 100 } as T
    }
    if (route === 'files/report') {
      reports.push(structuredClone(body) as Report)
      if (guard && !(body as Report).releaseTarget.existingReleaseId) {
        throw new PublisherError('PlutoFish 登记资源失败：同季已有相近版本（HTTP 409）', false, undefined,
          { stage: '登记资源', code: 'PUBLISHER_SEQUEL_SPLIT_GUARD', httpStatus: 409 })
      }
      return { outcome: 'applied' } as T
    }
    if (input.action === 'start') return { dispatch: { status: 'ready', pickCode: 'task', bucket: 'b', object: 'o', endpoint: 'https://up-file.115.com', callback: '{}' } } as T
    return { dispatch: { status: 'uploading' } } as T
  }
  const factory: OSSFactory = () => { throw new Error('秒传任务不应进入分片上传') }
  const worker = new PublicationWorker(connection, value => { view = value }, { directory, factory, manual: true })
  const settle = async (stage: string) => {
    for (let i = 0; i < 200; i++) {
      await worker.tick()
      if (view.progress?.stage === stage) return
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error(`expected ${stage}: ${view.progress?.error}`)
  }
  const close = async () => { await worker.close(); connection.close(); rmSync(directory, { recursive: true, force: true }) }
  return { draft, worker, reports, settle, close, queries: () => queries, allow: () => { guard = false } }
}

test('续集上报前按成品版本名唯一命中已有版本时直接归入', async () => {
  const existing = 'c'.repeat(32)
  const f = await fixture([{ id: existing, name: 'S01.1080p.YK.WEB-DL.H264-GVS' }])
  try {
    f.worker.event(f.draft, { id: 1, done: true, status: '完成', pct: 1, log: '', err: '' })
    await f.settle('completed')
    expect(f.queries()).toBe(1)
    expect(f.reports).toHaveLength(1)
    expect(f.reports[0]!.releaseTarget.existingReleaseId).toBe(existing)
    expect(f.reports[0]!.releaseTarget.forceNew).toBeUndefined()
  } finally { await f.close() }
})

test('续集闸门拦下后确认新建只重试登记，发布清单记录 forceNew', async () => {
  const f = await fixture([{ id: 'd'.repeat(32), name: 'S01.1080p.YK.WEB-DL.HEVC-GVS' }])
  try {
    f.worker.event(f.draft, { id: 1, done: true, status: '完成', pct: 1, log: '', err: '' })
    await f.settle('failed')
    expect(f.reports).toHaveLength(1)
    expect(() => f.worker.retarget(f.draft.fileKey, { existingReleaseId: 'not-an-id' })).toThrow('所选版本标识无效')
    f.worker.retarget(f.draft.fileKey, { forceNew: true })
    f.allow()
    f.worker.control(f.draft.fileKey, 'resume')
    await f.settle('completed')
    expect(f.reports).toHaveLength(2)
    expect(f.reports[1]!.releaseTarget).toMatchObject({ forceNew: true })
    expect(f.reports[1]!.releaseTarget.existingReleaseId).toBeUndefined()
    // 确认新建后不再二次核对版本。
    expect(f.queries()).toBe(1)
    expect(() => f.worker.retarget(f.draft.fileKey, { forceNew: true })).toThrow('只有登记失败的任务可以更改目标版本')
  } finally { await f.close() }
})
