import { expect, test } from 'bun:test'
import type { ReleaseOption } from './release-selection'
import { sequelCandidates, sequelEpisode, sequelGuardReason } from './sequel-guard'

const row = (id: string, name: string, patch: Partial<ReleaseOption> = {}): ReleaseOption =>
  ({ id, name, resolution: '2160p', dynamicRange: 'SDR', status: 'published', seasonNumber: 1, ...patch })

test('第 2 集起才启用续集护栏，电影与第 1 集照常新建', () => {
  expect(sequelEpisode('tv', 13)).toBe(true)
  expect(sequelEpisode('tv', 1)).toBe(false)
  expect(sequelEpisode('tv', 0)).toBe(false)
  expect(sequelEpisode('movie', 5)).toBe(false)
})

test('同季同画质的相近版本按差异最少排前，并写明差异', () => {
  const version = { name: 'S01.2160p.MGTV.WEB-DL.50fps.HEVC.AAC.2.0-WF', resolution: '2160p', dynamicRange: 'SDR' }
  const candidates = sequelCandidates([
    row('far', 'S01.2160p.MGTV.WEB-DL.AVC.DDP.5.1-WF', { latestEpisode: 20 }),
    row('main', 'S01.2160p.MGTV.WEB-DL.HEVC.AAC.2.0-WF', { latestEpisode: 12 }),
    row('platform', 'S01.2160p.TX.WEB-DL.HEVC.AAC.2.0-WF'),
    row('hdr', 'S01.2160p.MGTV.WEB-DL.HDR10.HEVC-WF', { dynamicRange: 'HDR10' }),
    row('down', 'S01.2160p.MGTV.WEB-DL.HEVC.AAC.2.0-WF', { status: 'unpublished' }),
    row('1080', 'S01.1080p.MGTV.WEB-DL.HEVC.AAC.2.0-WF', { resolution: '1080p' }),
  ], version)
  expect(candidates.map(c => c.release.id)).toEqual(['main', 'far'])
  expect(candidates[0]!.differences).toEqual(['帧率 50fps / 已有 未标注'])
  const reason = sequelGuardReason(13, candidates)
  expect(reason).toContain('第 13 集未匹配到已有版本')
  expect(reason).toContain('「S01.2160p.MGTV.WEB-DL.HEVC.AAC.2.0-WF」等 2 个版本（更新至第 12 集；差异：帧率 50fps / 已有 未标注）')
})

test('平台不明时制作组明确不同视为独立版本', () => {
  const version = { name: 'S01.2160p.WEB-DL.HEVC-AAA', resolution: '2160p', dynamicRange: 'SDR' }
  expect(sequelCandidates([row('b', 'S01.2160p.WEB-DL.HEVC-BBB'), row('a', 'S01.2160p.WEB-DL.AVC-AAA')], version).map(c => c.release.id)).toEqual(['a'])
  expect(sequelGuardReason(2, [])).toBe('')
})

test('单独的 WEB 不算平台，制作组不同仍视为独立版本', () => {
  const version = { name: 'S01.720p.WEB.WEB-DL.SDR.AVC-制作组', resolution: '720p', dynamicRange: 'SDR' }
  expect(sequelCandidates([row('a', 'S01.720p.WEB.WEB-DL.SDR.AVC-Team.Web-Release', { resolution: '720p' })], version)).toEqual([])
})
