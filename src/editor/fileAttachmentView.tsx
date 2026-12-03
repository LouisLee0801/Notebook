import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { useAssetUrl } from '../assets/assetStore'
import { formatSize } from './formatSize'

// 編輯器內的附件：外觀與唯讀輸出（renderHTML）相同，
// 差別是檔案可能存在別處（asset: 參照），這裡會解析成實際可下載的網址。
export function AttachmentView({ node, selected }: NodeViewProps) {
  const { url, state } = useAssetUrl(node.attrs.src as string)
  const name = (node.attrs.name as string) || '檔案'
  return (
    <NodeViewWrapper>
      <a
        className={`file-attach${selected ? ' ProseMirror-selectednode' : ''}`}
        data-file-attachment=""
        data-asset-state={state}
        href={url ?? '#'}
        download={name}
        contentEditable={false}
        // 檔案還沒準備好時點了不要跳頁
        onClick={(e) => {
          if (!url) e.preventDefault()
        }}
      >
        📎 {name}
        {formatSize(Number(node.attrs.size) || 0)}
        {state === 'loading' && '（載入中…）'}
        {state === 'missing' && '（暫時無法取得：離線，或尚未從雲端同步過來）'}
      </a>
    </NodeViewWrapper>
  )
}
