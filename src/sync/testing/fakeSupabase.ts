// 測試用的假 Supabase：在記憶體裡模擬同步會用到的那一小部分 PostgREST／Realtime／Auth 行為。
//
// 刻意模擬的「真實世界陷阱」：
//   * 沒帶權杖（或拿不到登入狀態）時退回公開金鑰 → 權限規則讓查詢回傳「零筆、沒有錯誤」
//   * 權杖過期 → 401 錯誤
//   * 單筆超過 maxRecordBytes 的 Realtime 事件只帶小欄位，並附上 413 錯誤
//   * 可指定某些查詢逾時（例如抓太多大卡片）
//
// 只被測試匯入，不會進到 App 的建置結果。

type Row = Record<string, unknown>

interface QueryError {
  message: string
  code?: string
}
interface Result<T> {
  data: T | null
  error: QueryError | null
  status: number
  count: number | null
}

type Filter =
  | { kind: 'eq'; col: string; value: unknown }
  | { kind: 'lte'; col: string; value: number }
  | { kind: 'in'; col: string; values: unknown[] }
  | { kind: 'match'; obj: Record<string, unknown> }

export interface QueryLog {
  table: string
  method: 'select' | 'update' | 'upsert' | 'delete'
  cols: string
  filters: Filter[]
  token: string
}

type RealtimeCallback = (payload: Record<string, unknown>) => void

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

class FakeQuery implements PromiseLike<Result<unknown>> {
  method: QueryLog['method'] = 'select'
  cols = '*'
  countExact = false
  filters: Filter[] = []
  orders: { col: string; asc: boolean }[] = []
  rangeSpec: [number, number] | null = null
  payload: Row | null = null
  ignoreDuplicates = false
  returning = false
  headers: Record<string, string> = {}

  constructor(
    private server: FakeSupabase,
    readonly table: string,
  ) {}

  select(cols = '*', opts?: { count?: string }) {
    if (this.method === 'select') {
      this.cols = cols
      this.countExact = opts?.count === 'exact'
    } else {
      this.returning = true
      this.cols = cols
    }
    return this
  }
  update(values: Row) {
    this.method = 'update'
    this.payload = values
    return this
  }
  upsert(values: Row, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.method = 'upsert'
    this.payload = values
    this.ignoreDuplicates = Boolean(opts?.ignoreDuplicates)
    return this
  }
  delete() {
    this.method = 'delete'
    return this
  }
  eq(col: string, value: unknown) {
    this.filters.push({ kind: 'eq', col, value })
    return this
  }
  lte(col: string, value: number) {
    this.filters.push({ kind: 'lte', col, value })
    return this
  }
  in(col: string, values: unknown[]) {
    this.filters.push({ kind: 'in', col, values })
    return this
  }
  match(obj: Record<string, unknown>) {
    this.filters.push({ kind: 'match', obj })
    return this
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push({ col, asc: opts?.ascending !== false })
    return this
  }
  setHeader(name: string, value: string) {
    this.headers[name] = value
    return this
  }
  then<A = Result<unknown>, B = never>(
    onfulfilled?: ((value: Result<unknown>) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    // 跟真的網路一樣非同步回應
    return new Promise<Result<unknown>>((resolve) => setTimeout(() => resolve(this.server.execute(this)), 0)).then(
      onfulfilled,
      onrejected,
    )
  }
  range(from: number, to: number) {
    this.rangeSpec = [from, to]
    return this
  }
}

export class FakeSupabase {
  /** 資料表 → 主鍵字串 → 列（含 user_id、client_id） */
  readonly tables = new Map<string, Map<string, Row>>()
  /** 每張表的主鍵欄位 */
  readonly keys: Record<string, string[]> = {}
  readonly anonKey = 'publishable-key'
  /** 權杖 → 使用者 */
  readonly tokens = new Map<string, string>()
  readonly expired = new Set<string>()
  /** auth.getSession() 回傳的登入狀態（設成 null 模擬續期失敗） */
  session: { access_token: string; user: { id: string } } | null = null
  /** 模擬 Realtime 對大列的處理（Supabase 預設 1MB） */
  maxRecordBytes = 1024 * 1024
  /** 指定哪些查詢要失敗（回傳 null 表示正常） */
  failWith: ((q: QueryLog) => { status: number; message: string; code?: string } | null) | null = null
  readonly log: QueryLog[] = []
  private realtime: RealtimeCallback[] = []

  constructor(tableKeys: Record<string, string[]>) {
    for (const [name, keys] of Object.entries(tableKeys)) {
      this.keys[name] = keys
      this.tables.set(name, new Map())
    }
  }

  /** 清空所有狀態（每個測試開始前呼叫） */
  reset() {
    for (const map of this.tables.values()) map.clear()
    this.tokens.clear()
    this.expired.clear()
    this.session = null
    this.failWith = null
    this.maxRows = null
    this.log.length = 0
    this.realtime = []
  }

  /** PostgREST 的 max-rows：一次最多回傳幾筆（null 代表不限） */
  maxRows: number | null = null

  /** 建一個帳號並登入，回傳權杖 */
  signIn(userId: string, token = `token-${userId}`) {
    this.tokens.set(token, userId)
    this.session = { access_token: token, user: { id: userId } }
    return token
  }

  keyString(table: string, row: Row): string {
    return JSON.stringify(this.keys[table].map((k) => String(row[k])))
  }

  rows(table: string): Row[] {
    return [...this.tables.get(table)!.values()].map(clone)
  }

  get(table: string, key: Row): Row | undefined {
    const row = this.tables.get(table)!.get(this.keyString(table, key))
    return row ? clone(row) : undefined
  }

  /** 另一台電腦直接寫進雲端（會觸發 Realtime） */
  remoteWrite(table: string, row: Row) {
    const map = this.tables.get(table)!
    const key = this.keyString(table, row)
    const existed = map.has(key)
    map.set(key, clone(row))
    this.emit(existed ? 'UPDATE' : 'INSERT', table, row, null)
  }

  /** 另一台電腦刪掉一列（會觸發 Realtime） */
  remoteDelete(table: string, key: Row) {
    const map = this.tables.get(table)!
    const k = this.keyString(table, key)
    const old = map.get(k)
    if (!old) return
    map.delete(k)
    this.emit('DELETE', table, null, old)
  }

  /** 預先放好雲端資料（不觸發 Realtime） */
  seed(table: string, rows: Row[]) {
    const map = this.tables.get(table)!
    for (const row of rows) map.set(this.keyString(table, row), clone(row))
  }

  private emit(eventType: string, table: string, next: Row | null, old: Row | null) {
    const size = JSON.stringify(next ?? old).length
    const tooBig = size > this.maxRecordBytes
    // 超過上限：只留值很小的欄位（Supabase Realtime 的實際行為）
    const shrink = (row: Row | null) =>
      row && tooBig
        ? Object.fromEntries(Object.entries(row).filter(([, v]) => JSON.stringify(v ?? null).length <= 64))
        : row
    const payload = {
      schema: 'public',
      table,
      eventType,
      new: shrink(next) ?? {},
      old: shrink(old) ?? {},
      errors: tooBig ? ['Error 413: Payload Too Large'] : null,
    }
    for (const cb of this.realtime) setTimeout(() => cb(clone(payload)), 0)
  }

  private matches(row: Row, filters: Filter[]): boolean {
    return filters.every((f) => {
      if (f.kind === 'eq') return String(row[f.col]) === String(f.value)
      if (f.kind === 'lte') return row[f.col] !== null && row[f.col] !== undefined && Number(row[f.col]) <= f.value
      if (f.kind === 'in') return f.values.map(String).includes(String(row[f.col]))
      return Object.entries(f.obj).every(([k, v]) => String(row[k]) === String(v))
    })
  }

  execute(q: FakeQuery): Result<unknown> {
    // 沒指定權杖時跟 supabase-js 一樣：用目前登入狀態，拿不到就退回公開金鑰
    const header = q.headers.Authorization ?? `Bearer ${this.session?.access_token ?? this.anonKey}`
    const token = header.replace(/^Bearer /, '')
    const entry: QueryLog = { table: q.table, method: q.method, cols: q.cols, filters: q.filters, token }
    this.log.push(entry)

    if (this.expired.has(token)) {
      return { data: null, error: { message: 'JWT expired', code: 'PGRST301' }, status: 401, count: null }
    }
    const failure = this.failWith?.(entry)
    if (failure) return { data: null, error: failure, status: failure.status, count: null }

    const userId = this.tokens.get(token) ?? null // 公開金鑰：沒有使用者
    const map = this.tables.get(q.table)
    if (!map) return { data: null, error: { message: `relation "${q.table}" does not exist` }, status: 404, count: null }
    // 權限規則：只看得到自己的列
    const visible = [...map.values()].filter((r) => userId !== null && r.user_id === userId)
    const project = (row: Row) =>
      q.cols === '*' ? clone(row) : Object.fromEntries(q.cols.split(',').map((c) => [c.trim(), clone(row[c.trim()])]))

    if (q.method === 'select') {
      let rows = visible.filter((r) => this.matches(r, q.filters))
      for (const o of [...q.orders].reverse()) {
        rows = [...rows].sort((a, b) => {
          const x = String(a[o.col])
          const y = String(b[o.col])
          return (x < y ? -1 : x > y ? 1 : 0) * (o.asc ? 1 : -1)
        })
      }
      const total = rows.length
      if (q.rangeSpec) rows = rows.slice(q.rangeSpec[0], q.rangeSpec[1] + 1)
      if (this.maxRows !== null) rows = rows.slice(0, this.maxRows)
      return { data: rows.map(project), error: null, status: 200, count: q.countExact ? total : null }
    }

    if (q.method === 'update') {
      const targets = visible.filter((r) => this.matches(r, q.filters))
      const out: Row[] = []
      for (const r of targets) {
        const next = { ...r, ...clone(q.payload!) }
        map.set(this.keyString(q.table, next), next)
        out.push(next)
        this.emit('UPDATE', q.table, next, r)
      }
      return { data: q.returning ? out.map(project) : null, error: null, status: 200, count: null }
    }

    if (q.method === 'upsert') {
      const payload = clone(q.payload!)
      if (userId === null || payload.user_id !== userId) {
        return {
          data: null,
          error: { message: 'new row violates row-level security policy', code: '42501' },
          status: 403,
          count: null,
        }
      }
      const key = this.keyString(q.table, payload)
      const existing = map.get(key)
      if (existing) {
        if (q.ignoreDuplicates) return { data: q.returning ? [] : null, error: null, status: 201, count: null }
        const next = { ...existing, ...payload }
        map.set(key, next)
        this.emit('UPDATE', q.table, next, existing)
        return { data: q.returning ? [project(next)] : null, error: null, status: 201, count: null }
      }
      map.set(key, payload)
      this.emit('INSERT', q.table, payload, null)
      return { data: q.returning ? [project(payload)] : null, error: null, status: 201, count: null }
    }

    // delete
    const targets = visible.filter((r) => this.matches(r, q.filters))
    for (const r of targets) {
      map.delete(this.keyString(q.table, r))
      this.emit('DELETE', q.table, null, r)
    }
    return { data: null, error: null, status: 204, count: null }
  }

  /** 給 vi.mock 用的 supabase 物件 */
  client() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- 回傳的物件方法裡要用到這個伺服器
    const server = this
    return {
      from(table: string) {
        return new FakeQuery(server, table)
      },
      auth: {
        async getSession() {
          return { data: { session: server.session }, error: null }
        },
      },
      channel() {
        const channel = {
          on(_type: string, _filter: unknown, cb: RealtimeCallback) {
            server.realtime.push(cb)
            return channel
          },
          subscribe() {
            return channel
          },
        }
        return channel
      },
      async removeChannel() {
        server.realtime = []
        return 'ok'
      },
    }
  }
}
