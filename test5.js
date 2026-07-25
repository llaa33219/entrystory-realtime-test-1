(async () => {
  if (window.__esLive) clearInterval(window.__esLiveTimer);
  window.__esLive = true;

  const INTERVAL     = 1000;  // 틱 간격(ms) — 틱당 요청 정확히 1개
  const POST_EVERY   = 5;     // 글 요청: 최대 N틱 안에 1번
  const POST_DISPLAY = 20;    // 글 갱신 범위 (상위 N개)
  const CMT_DISPLAY  = 10;    // 댓글 페이지 크기 (사이트 규칙과 동일)
  const LIST_PATH    = '/community/entrystory/list';
  const GOTO_BUTTON  = true;  // ⋯ 메뉴에 "게시글로 이동" 버튼 추가

  // ── React fiber 유틸 (CSS 클래스명 비의존) ──
  function rootFiber() {
    const el = document.getElementById('__next');
    if (!el) return null;
    const k = Object.keys(el).find(k => k.startsWith('__reactContainer$'));
    return k ? el[k] : null;
  }
  function* walkFibers(root) {
    const stack = [root];
    while (stack.length) {
      const f = stack.pop();
      if (!f) continue;
      yield f;
      if (f.child) stack.push(f.child);
      if (f.sibling) stack.push(f.sibling);
    }
  }
  function findQueryClient() {
    const root = rootFiber();
    if (!root) return null;
    for (const f of walkFibers(root)) {
      const v = f.memoizedProps && f.memoizedProps.value;
      if (v && typeof v.getQueryCache === 'function' && typeof v.setQueryData === 'function') return v;
    }
    return null;
  }
  function findOpenCommentTargets() {
    const root = rootFiber();
    if (!root) return null;
    const open = new Set();
    for (const f of walkFibers(root)) {
      const p = f.memoizedProps;
      if (p && typeof p.visible === 'boolean' && typeof p.target === 'string'
          && typeof p.onClickFold === 'function') {
        if (p.visible) open.add(p.target);
      }
    }
    return open;
  }

  const qc = findQueryClient();
  if (!qc) return 'QueryClient not found';

  const csrf = JSON.parse(document.getElementById('__NEXT_DATA__').textContent)
                 .props.initialProps.csrfToken;
  const HEADERS = { 'Content-Type': 'application/json',
                    'x-client-type': 'Client',
                    'CSRF-Token': csrf };

  const IMG = `id name label { ko en ja vn } filename imageType
               dimension { width height } trimmed { filename width height }`;
  const USER = `id nickname profileImage { ${IMG} } status { following follower }
                description role mark { ${IMG} }`;

  async function gql(op, query, variables) {
    const r = await fetch(`/graphql/${op}`, {
      method: 'POST', credentials: 'include', headers: HEADERS,
      body: JSON.stringify({ query, variables })
    });
    const j = await r.json();
    if (j.errors) throw new Error(j.errors[0].message);
    return j.data;
  }

  // ══ 글: URL 파라미터 추적 ══
  function currentListParams() {
    const p = new URLSearchParams(location.search);
    return {
      sort:  p.get('sort') || 'created',
      term:  p.get('term') || 'all',
      query: p.get('query') || null,
    };
  }

  function findPostQueries() {
    return qc.getQueryCache().findAll()
      .filter(q => Array.isArray(q.queryKey) && q.queryKey[0] === 'SELECT_ENTRYSTORY');
  }

  function findPostQuery() {
    const { sort, term, query } = currentListParams();
    const qs = findPostQueries();
    return qs.find(q => q.queryKey[1] === sort && q.queryKey[2] === term && (q.queryKey[3] ?? null) === query)
        || qs.find(q => { try { return q.isActive ? q.isActive() : false; } catch { return false; } })
        || qs[0] || null;
  }

  const POST_Q = `query SELECT_ENTRYSTORY($pageParam: PageParam, $query: String, $user: String, $category: String, $term: String, $prefix: String, $progress: String, $discussType: String, $searchType: String, $searchAfter: JSON, $tag: String) {
    discussList(pageParam: $pageParam, query: $query, user: $user, category: $category, term: $term, prefix: $prefix, progress: $progress, discussType: $discussType, searchType: $searchType, searchAfter: $searchAfter, tag: $tag) {
      total
      list {
        id content created commentsLength likesLength isLike
        user { ${USER} }
        image { ${IMG} }
        sticker { ${IMG} }
      }
      searchAfter
    }
  }`;

  async function fetchLatestPosts() {
    const { sort, term, query } = currentListParams();
    const d = await gql('SELECT_ENTRYSTORY', POST_Q, {
      query, category: 'free', discussType: 'entrystory', searchType: 'scroll',
      term, pageParam: { display: POST_DISPLAY, sort } });
    return d.discussList;
  }

  function upsertPosts(queryKey, dl, allowPrepend) {
    let added = 0, updated = 0;
    qc.setQueryData(queryKey, (old) => {
      if (!old?.pages?.length) return old;
      const freshById = new Map(dl.list.map(p => [p.id, p]));
      let dirty = false;
      const pages = old.pages.map(pg => {
        const c = pg.discussList;
        let touched = false;
        const list = c.list.map(p => {
          const f = freshById.get(p.id);
          if (!f) return p;
          freshById.delete(p.id);
          const merged = { ...p, ...f };
          if (p.content === merged.content && p.likesLength === merged.likesLength &&
              p.commentsLength === merged.commentsLength && p.isLike === merged.isLike) return p;
          touched = true; updated++;
          return merged;
        });
        if (!touched) return pg;
        dirty = true;
        return { ...pg, discussList: { ...c, list } };
      });
      let out = pages;
      if (allowPrepend) {
        const newestId = old.pages.flatMap(pg => pg.discussList.list.map(p => p.id))
          .reduce((a, b) => (b > a ? b : a), '');
        const fresh = dl.list.filter(p => freshById.has(p.id) && p.id > newestId);
        if (fresh.length) {
          added = fresh.length; dirty = true;
          out = [...pages];
          const d0 = out[0].discussList;
          out[0] = { ...out[0], discussList: { ...d0, list: [...fresh, ...d0.list] } };
        }
      }
      if (out[0].discussList.total !== dl.total) {
        dirty = true;
        if (out === pages) out = [...pages];
        const d0 = out[0].discussList;
        out[0] = { ...out[0], discussList: { ...d0, total: dl.total } };
      }
      return dirty ? { ...old, pages: out } : old;
    });
    return { added, updated };
  }

  async function syncPosts() {
    if (location.pathname !== LIST_PATH) return;
    const pq = findPostQuery();
    if (!pq) return;
    const dl = await fetchLatestPosts();
    const { sort } = currentListParams();
    const { added, updated } = upsertPosts(pq.queryKey, dl, sort === 'created');
    const parts = [];
    if (added)   parts.push(`새 글 ${added}개`);
    if (updated) parts.push(`갱신 ${updated}개`);
    if (parts.length) console.log(`[글] ${parts.join(', ')}`);
  }

  function updatePostCommentCount(postId, total) {
    for (const q of findPostQueries()) {
      qc.setQueryData(q.queryKey, (old) => {
        if (!old?.pages?.length) return old;
        let dirty = false;
        const pages = old.pages.map(pg => {
          const dl = pg.discussList;
          const i = dl.list.findIndex(p => p.id === postId);
          if (i === -1 || dl.list[i].commentsLength === total) return pg;
          dirty = true;
          const list = [...dl.list];
          list[i] = { ...list[i], commentsLength: total };
          return { ...pg, discussList: { ...dl, list } };
        });
        return dirty ? { ...old, pages } : old;
      });
    }
  }

  // ══ 댓글 ══
  const CMT_Q = `query SELECT_COMMENTS($pageParam: PageParam, $target: String, $searchAfter: JSON, $likesLength: Int, $groupId: ID) {
    commentList(pageParam: $pageParam, target: $target, searchAfter: $searchAfter, likesLength: $likesLength, groupId: $groupId) {
      total searchAfter
      list {
        id user { ${USER} } content created removed blamed blamedBy
        commentsLength likesLength isLike hide pinned
        image { ${IMG} } sticker { ${IMG} }
      }
    }
  }`;

  async function fetchComments(postId, variables) {
    return (await gql('SELECT_COMMENTS', CMT_Q, { target: postId, ...variables })).commentList;
  }

  function syncCommentPages(old, { toUpdate, fresh, total, desc }) {
    if (!old?.pages?.length) return { data: old, updatedN: 0, appendedN: 0, overflowN: 0 };
    let updatedN = 0, appendedN = 0, overflowN = 0;
    let dirty = false;
    const byId = new Map(toUpdate.map(c => [c.id, c]));

    let pages = old.pages.map(pg => {
      const cl = pg.commentList;
      let touched = cl.total !== total;
      const list = cl.list.map(c => {
        const f = byId.get(c.id);
        if (!f) return c;
        const merged = { ...c, ...f };
        if (JSON.stringify(c) === JSON.stringify(merged)) return c;
        touched = true; updatedN++;
        return merged;
      });
      if (!touched) return pg;
      dirty = true;
      return { ...pg, commentList: { ...cl, total, list } };
    });

    if (fresh.length) {
      const cur = new Set(pages.flatMap(pg => pg.commentList.list.map(c => c.id)));
      const rf = fresh.filter(c => !cur.has(c.id));
      if (rf.length) {
        dirty = true;
        pages = pages.map(pg => ({ ...pg, commentList: { ...pg.commentList, list: [...pg.commentList.list] } }));
        if (desc) {
          for (const f of rf) {
            pages[0].commentList.list.unshift(f); appendedN++;
            for (let i = 0; pages[i].commentList.list.length > CMT_DISPLAY; i++) {
              const x = pages[i].commentList.list.pop();
              pages[i].commentList.searchAfter = x.id;
              if (pages[i + 1]) pages[i + 1].commentList.list.unshift(x);
              else pages.push({ commentList: { total, searchAfter: null, list: [x] } });
            }
          }
        } else {
          const cl = pages[pages.length - 1].commentList;
          const room = CMT_DISPLAY - cl.list.length;
          const fit = rf.slice(0, Math.max(room, 0));
          if (fit.length) { cl.list.push(...fit); appendedN += fit.length; }
          const overflow = rf.slice(fit.length);
          if (overflow.length) { overflowN = overflow.length; cl.searchAfter = overflow[0].id; }
        }
      }
    }
    return { data: dirty ? { ...old, pages } : old, updatedN, appendedN, overflowN };
  }

  async function syncComments(q) {
    const postId = q.queryKey[1];
    const data = q.state.data;
    if (!data?.pages?.length) return null;
    const loaded = data.pages.flatMap(p => p.commentList.list);
    const desc = q.queryKey[2] === 'created';

    if (!loaded.length) {
      const dl0 = await fetchComments(postId, {
        pageParam: { display: CMT_DISPLAY, sort: 'created', order: desc ? -1 : 1 } });
      if (!dl0.list.length) return null;
      qc.setQueryData(q.queryKey, { pages: [{ commentList: dl0 }], pageParams: [undefined] });
      updatePostCommentCount(postId, dl0.total);
      return { updated: 0, appended: dl0.list.length, overflowN: 0, total: dl0.total, refilled: true };
    }

    const known = new Set(loaded.map(c => c.id));
    const lastLoaded = loaded.reduce((a, c) => (c.id > a.id ? c : a));

    let win, total;
    if (desc) {
      const dl = await fetchComments(postId, { pageParam: { display: CMT_DISPLAY * 2, sort: 'created', order: -1 } });
      win = [...dl.list].reverse();
      total = dl.total;
    } else {
      let dl = await fetchComments(postId, { searchAfter: lastLoaded.id,
        pageParam: { display: CMT_DISPLAY, sort: 'created', order: 1 } });
      if (!dl.list.length) {
        dl = await fetchComments(postId, { pageParam: { display: CMT_DISPLAY, sort: 'created', order: -1 } });
        win = [...dl.list].reverse();
      } else {
        win = dl.list;
      }
      total = dl.total;
    }

    const toUpdate = win.filter(c => known.has(c.id));
    const fresh = win.filter(c => !known.has(c.id) && c.id > lastLoaded.id);

    let res;
    qc.setQueryData(q.queryKey, (old) => {
      res = syncCommentPages(old, { toUpdate, fresh, total, desc });
      return res.data;
    });

    updatePostCommentCount(postId, total);
    return { ...res, total };
  }

  function findCommentQuery(target) {
    const qs = qc.getQueryCache().findAll()
      .filter(q => Array.isArray(q.queryKey) && q.queryKey[0] === 'SELECT_COMMENTLIST'
                && q.queryKey[1] === target);
    return qs.find(q => { try { return q.isActive && q.isActive(); } catch { return false; } })
        || qs.find(q => q.state.data?.pages?.length)
        || qs[0] || null;
  }

  async function syncOneThread(target) {
    const q = findCommentQuery(target);
    if (!q) return;
    const res = await syncComments(q);
    if (res && (res.appended || res.updated || res.overflowN)) {
      const parts = [];
      if (res.refilled)  parts.push(`스레드 채움 ${res.appended}개`);
      else if (res.appended) parts.push(`새 댓글 ${res.appended}개 표시`);
      if (res.updated)   parts.push(`기존 댓글 갱신 ${res.updated}개`);
      if (res.overflowN) parts.push(`더보기로 ${res.overflowN}개 대기`);
      console.log(`[댓글] ${target.slice(-6)} ${parts.join(', ')}`);
    }
  }

  // ══ ⋯ 메뉴에 "게시글로 이동" 버튼 주입 — 전부 fiber 기반 (CSS 클래스명 무관) ══
  function postIdOf(el) {
    const k = Object.keys(el).find(x => x.startsWith('__reactFiber$'));
    let f = k ? el[k] : null;
    while (f) {
      const p = f.memoizedProps;
      if (p && typeof p.id === 'string' && /^[0-9a-f]{24}$/.test(p.id)
          && typeof p.commentsLength === 'number' && 'updateItem' in p) return p.id;
      f = f.return;
    }
    return null;
  }
  function findUlUnder(fiber) {
    for (const f of walkFibers(fiber.child ?? fiber)) {
      if (f.stateNode instanceof HTMLUListElement) return f.stateNode;
    }
    return null;
  }
  function menuUls() {
    const root = rootFiber();
    if (!root) return [];
    const uls = new Set();
    for (const f of walkFibers(root)) {
      const p = f.memoizedProps;
      // 사이트 메뉴 컴포넌트 식별: 신고하기/숨기기 핸들러 props (소스상 이름이라 빌드에 안 바뀜)
      if (p && typeof p.onClickReport === 'function' && typeof p.isDiscussWriter !== 'undefined') {
        const ul = findUlUnder(f);
        if (ul) uls.add(ul);
      }
    }
    return [...uls];
  }
  function injectGotoButtons() {
    if (!GOTO_BUTTON) return;
    for (const ul of menuUls()) {
      if (ul.querySelector(':scope > li[data-esgoto]')) continue;
      const postId = postIdOf(ul);
      if (!postId) continue;
      const li = document.createElement('li');
      li.dataset.esgoto = '1';
      const a = document.createElement('a');
      a.href = `/community/entrystory/${postId}`;
      a.target = '_blank';              // 새 탭 — 같은 탭 이동 시 스크립트가 죽어서
      a.rel = 'noopener noreferrer';
      a.textContent = '게시글로 이동';
      a.addEventListener('click', e => e.stopPropagation());
      li.appendChild(a);
      ul.appendChild(li);
    }
  }

  // ══ 스케줄러: 틱당 요청 1개. 글 = 최대 5틱에 1번, 사이 슬롯은 댓글 라운드로빈 ══
  let tick = 0, rr = 0;
  function openTargetsSorted() {
    const open = findOpenCommentTargets();
    if (open) return [...open].sort();
    return [...new Set(qc.getQueryCache().findAll()
      .filter(q => Array.isArray(q.queryKey) && q.queryKey[0] === 'SELECT_COMMENTLIST')
      .filter(q => { try { return q.isActive ? q.isActive() : false; } catch { return false; } })
      .map(q => q.queryKey[1]))].sort();
  }

  window.__esLiveTimer = setInterval(async () => {
    try {
      injectGotoButtons();   // DOM 전용 — 요청 아님
      const postSlot = tick % POST_EVERY === 0;
      let didPost = false;
      if (!postSlot) {
        const targets = openTargetsSorted();
        if (targets.length) {
          const target = targets[rr % targets.length];
          rr++;
          await syncOneThread(target);
        } else {
          await syncPosts(); didPost = true;
        }
      } else {
        await syncPosts(); didPost = true;
      }
      if (++tick % 15 === 0) {
        const n = openTargetsSorted().length;
        console.log(`[실시간] 동작 중 — 열린 댓글창 ${n}개, 글 주기 ${didPost ? '고정 ' + POST_EVERY : Math.min(n + 1, POST_EVERY)}틱`);
      }
    } catch (e) { console.warn('[실시간] 실패', e); }
  }, INTERVAL);

  // ══ 진단: 콘솔에서 __esLiveDebug() 실행 ══
  window.__esLiveDebug = async () => {
    const prm = currentListParams();
    console.log('⓪ 현재 URL 파라미터:', `sort=${prm.sort} term=${prm.term} query=${prm.query ?? '(없음)'}`,
      '| 목록 페이지:', location.pathname === LIST_PATH ? 'O' : `X (${location.pathname})`);
    const pq = findPostQuery();
    console.log('⓪ 매칭된 글 쿼리키:', pq ? JSON.stringify(pq.queryKey) : '없음');
    console.log('⓪ 스케줄: tick', tick, '| 다음 라운드로빈 idx', rr, '| 열린 댓글창:', openTargetsSorted().map(id => id.slice(-6)));
    console.log('⓪ 메뉴 버튼:', menuUls().length, '개 메뉴 발견(fiber),',
      document.querySelectorAll('li[data-esgoto]').length, '개 주입됨');
    const qs = qc.getQueryCache().findAll()
      .filter(q => Array.isArray(q.queryKey) && q.queryKey[0] === 'SELECT_COMMENTLIST');
    for (const q of qs) {
      const d = q.state.data;
      const lp = d?.pages?.[d.pages.length - 1]?.commentList;
      console.log(`② 쿼리 ${q.queryKey[1]?.slice(-6)} [${q.queryKey[2]}]`,
        '| 페이지별:', d?.pages?.map(p => p.commentList.list.length),
        '| total:', lp?.total,
        '| searchAfter:', lp?.searchAfter ? String(lp.searchAfter).slice(-6) : 'null',
        '| 버튼 조건:', !!(lp?.searchAfter && (d?.pages?.length ?? 0) * CMT_DISPLAY < (lp?.total ?? 0)));
    }
    const target = openTargetsSorted()[0];
    if (target) {
      const dl = await fetchComments(target, { pageParam: { display: 5, sort: 'created', order: -1 } });
      console.log('③ 서버 최신 댓글:', dl.total, '개 중 최신 →',
        dl.list.map(c => `${c.id.slice(-6)} "${(c.content || '').slice(0, 15)}"`));
    }
  };

  injectGotoButtons();
  console.log(`[실시간] 시작 — 틱 ${INTERVAL}ms, 글 ${POST_EVERY}틱 주기, 댓글 라운드로빈, 게시글 이동 버튼 ${GOTO_BUTTON ? 'ON' : 'OFF'}`);
  return `live (scheduler + goto-post button, CSS-free)`;
})();
// 중지: clearInterval(window.__esLiveTimer); window.__esLive = false;
