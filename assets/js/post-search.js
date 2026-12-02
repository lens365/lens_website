const searchInput = document.getElementById('postSearch');
const postList = document.getElementById('postsList');
const searchRows = document.getElementById('postSearchRows');
const searchNotice = document.getElementById('searchNotice');
const pagination = document.querySelector('.pagination');
const pageRows = [...postList.children];
const posts = [...searchRows.content.children].map((row) => ({
    row,
    title: row.querySelector('.title').textContent.toLowerCase(),
    content: row.dataset.searchContent.toLowerCase(),
}));
let fuzzySearch;

function filterPosts() {
    const query = searchInput.value.trim().toLowerCase();
    if (pagination) pagination.hidden = Boolean(query);
    searchNotice.textContent = '';

    if (!query) {
        postList.replaceChildren(...pageRows);
        return;
    }

    const terms = query.split(/\s+/u);
    const titleMatches = [];
    const contentMatches = [];
    for (const post of posts) {
        if (terms.every((term) => post.title.includes(term))) {
            titleMatches.push(post);
        } else if (terms.every((term) => post.title.includes(term) || post.content.includes(term))) {
            contentMatches.push(post);
        }
    }

    let matches = titleMatches.concat(contentMatches);
    if (!matches.length && globalThis.Fuse) {
        fuzzySearch ??= new globalThis.Fuse(posts, {
            keys: ['title', 'content'],
            threshold: 0.35,
            ignoreLocation: true,
            minMatchCharLength: 2,
        });
        matches = fuzzySearch.search(query).map((result) => result.item);
    }

    postList.replaceChildren(...matches.map(({ row }) => {
        const result = row.cloneNode(true);
        result.removeAttribute('data-search-content');
        return result;
    }));
    if (!matches.length) searchNotice.textContent = searchRows.dataset.noResults;
}

searchInput.addEventListener('input', filterPosts);
searchInput.closest('.post-search').hidden = false;
filterPosts();
