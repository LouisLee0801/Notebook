import { useMemo } from 'react'
import { useInstanceStore } from '../store/useInstanceStore'
import { useWhiteboardStore } from '../store/useWhiteboardStore'
import { locateCards } from '../search/boardSearch'

// 卡片頁的「所在白板」：這張卡片放在哪些白板上，點了開啟白板並定位到它。
// 卡片是內容、白板是脈絡——從卡片要能一步回到它被擺放的地方。
export function CardLocations({ cardId }: { cardId: string }) {
  const instances = useInstanceStore((s) => s.instances)
  const boards = useWhiteboardStore((s) => s.boards)
  const locations = useMemo(
    () => locateCards(instances, boards).get(cardId) ?? [],
    [instances, boards, cardId],
  )
  if (locations.length === 0) return null

  return (
    <div className="card-locations" aria-label="所在白板">
      <span className="card-locations-label">在白板</span>
      {locations.map((loc) => (
        <button
          key={loc.boardId}
          type="button"
          title={`開啟白板「${loc.boardName}」並定位到這張卡片`}
          onClick={() => useWhiteboardStore.getState().openBoard(loc.boardId, loc.instanceId)}
          className="search-location"
        >
          ▦ {loc.boardName}
        </button>
      ))}
    </div>
  )
}
