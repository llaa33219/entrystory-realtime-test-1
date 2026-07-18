(async () => {
  if (window.__esLive) clearInterval(window.__esLiveTimer);
  window.__esLive = true;

  const INTERVAL = 1000;  // 간격(ms)

  function findQueryClient() {
    const li = document.querySelector('ul:has(a.like) > li') || document.body;
    const key = Object.keys(li).find(k => k.startsWith('__reactFiber$'));
    let f = li[key];
    while (f) {
      const v = f.memoizedProps && f.memoizedProps.value;
      if (v && typeof v.getQueryCache === 'function' && typeof v.setQueryData === 'function') return v;
      f = f.return;
    }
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

  // ══ 새 글 ══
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

  const postQuery = qc.getQueryCache().findAll()
    .find(q => Array.isArray(q.queryKey) && q.queryKey[0] === 'SELECT_ENTRYSTORY');
  if (!postQuery) return 'entrystory query not found';
  const POST_KEY = postQuery.queryKey;

  async function fetchLatestPosts() {
    const d = await gql('SELECT_ENTRYSTORY', POST_Q, {
      category: 'free', discussType: 'entrystory', searchType: 'scroll',
      term: 'all', pageParam: { display: 10, sort: 'created' } });
    return d.discussList;
  }

  function prependPosts(posts) {
    qc.setQueryData(POST_KEY, (old) => {
      if (!old?.pages?.length) return old;
      const existing = new Set(old.pages.flatMap(pg => pg.discussList.list.map(p => p.id)));
      const fresh = posts.filter(p => !existing.has(p.id));
      if (!fresh.length) return old;
      const pages = [...old.pages];
      const dl0 = pages[0].discussList;
      pages[0] = { ...pages[0], discussList: { ...dl0,
        total: dl0.total + fresh.length,
        list: [...fresh.reverse(), ...dl0.list] } };
      return { ...old, pages };
    });
  }

  // ══ 새 댓글 (열린 댓글창 전부) ══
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

  async function watchComments() {
    const queries = qc.getQueryCache().findAll()
      .filter(q => Array.isArray(q.queryKey) && q.queryKey[0] === 'SELECT_COMMENTLIST');
    for (const q of queries) {
      try {
        const postId = q.queryKey[1];
        const data = q.state.data;
        if (!data?.pages?.length) continue;
        const loaded = data.pages.flatMap(p => p.commentList.list);
        const known = new Set(loaded.map(c => c.id));
        const cursor = loaded.length ? loaded[loaded.length - 1].id : undefined;
        const dl = (await gql('SELECT_COMMENTS', CMT_Q, {
          target: postId, searchAfter: cursor,
          pageParam: { display: 10, sort: 'created', order: 1 } })).commentList;
        const fresh = dl.list.filter(c => !known.has(c.id));
        if (!fresh.length) continue;
        qc.setQueryData(q.queryKey, (old) => {
          if (!old?.pages?.length) return old;
          const pages = [...old.pages];
          const i = pages.length - 1, cl = pages[i].commentList;
          pages[i] = { ...pages[i], commentList: { ...cl,
            total: cl.total + fresh.length,
            list: [...cl.list, ...fresh] } };
          return { ...old, pages };
        });
        console.log('[댓글 실시간]', postId.slice(-6), '새 댓글', fresh.length, '개');
      } catch (e) { console.warn('[댓글 실시간] 실패', e); }
    }
  }

  let seen = new Set((await fetchLatestPosts()).list.map(p => p.id));
  console.log('[실시간] 시작, 기준', seen.size, '개');

  window.__esLiveTimer = setInterval(async () => {
    try {
      const dl = await fetchLatestPosts();
      const fresh = dl.list.filter(p => !seen.has(p.id));
      if (fresh.length) {
        fresh.forEach(p => seen.add(p.id));
        prependPosts(fresh);
        console.log('[실시간] 새 글', fresh.length, '개');
      }
    } catch (e) { console.warn('[실시간] 실패', e); }
    await watchComments();
  }, INTERVAL);

  return `live (posts+comments) @ ${INTERVAL}ms`;
})();
// 중지: clearInterval(window.__esLiveTimer); window.__esLive = false;
