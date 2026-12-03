import { Fragment } from 'react'
import { highlightSegments } from '../editor/text'

/** 把符合關鍵字的片段標亮（搜尋結果、卡片挑選共用） */
export function Highlighted({ text, tokens }: { text: string; tokens: string[] }) {
  if (tokens.length === 0) return <>{text}</>
  return (
    <>
      {highlightSegments(text, tokens).map((seg, i) =>
        seg.hit ? (
          <mark key={i} className="search-hit">
            {seg.text}
          </mark>
        ) : (
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  )
}
