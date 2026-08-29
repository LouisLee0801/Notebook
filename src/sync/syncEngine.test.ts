import { describe, expect, it } from 'vitest'
import { classifyMissing } from './syncEngine'

// 「本地有、雲端沒有」的三種情況
const markOf = (row: { id: string }) => `boardEdges:{"id":"${row.id}"}`

describe('classifyMissing', () => {
  const rows = [{ id: 'deleted-elsewhere' }, { id: 'created-offline' }, { id: 'edited-offline' }]
  const synced = new Set([markOf({ id: 'deleted-elsewhere' }), markOf({ id: 'edited-offline' })])
  const pending = new Set([markOf({ id: 'edited-offline' })])

  const result = classifyMissing(
    rows,
    markOf,
    (m) => pending.has(m),
    (m) => synced.has(m),
  )

  it('曾經同步成功、雲端已消失 → 本地跟著刪（別台電腦刪掉的）', () => {
    expect(result.toDeleteLocally.map((r) => r.id)).toEqual(['deleted-elsewhere'])
  })

  it('從沒同步過 → 補傳（離線期間新增的）', () => {
    expect(result.toUpload.map((r) => r.id)).toContain('created-offline')
  })

  it('本地還有未推送的修改 → 以本地為準補傳，不刪', () => {
    expect(result.toUpload.map((r) => r.id)).toContain('edited-offline')
    expect(result.toDeleteLocally.map((r) => r.id)).not.toContain('edited-offline')
  })

  it('沒有任何印記時（升級後第一次同步）一律補傳，不會誤刪', () => {
    const fresh = classifyMissing(
      rows,
      markOf,
      () => false,
      () => false,
    )
    expect(fresh.toDeleteLocally).toEqual([])
    expect(fresh.toUpload).toHaveLength(3)
  })
})
