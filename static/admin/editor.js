const page = new URL(location.href);
const editPath = page.searchParams.get('edit');
const field = (name) => document.getElementById(name);
const login = field('login');
const editorSection = field('editor');
const submit = field('submit');
const pendingImages = new Map();
let editor;
let articleSha;
let originalHeader = '';

const theme = localStorage.getItem('colorscheme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.theme = theme;
document.documentElement.style.colorScheme = theme;

if (editPath) {
    login.href += `&edit=${encodeURIComponent(editPath)}`;
    field('heading').textContent = 'Edit Post';
    submit.textContent = 'Save Changes';
    field('filename').readOnly = true;
}

function showStatus(message, isError = false) {
    const status = field('status');
    status.textContent = message;
    status.className = `status ${isError ? 'error' : 'success'}`;
}

async function blog(action, body, path) {
    const query = new URLSearchParams({ action });
    if (path) query.set('path', path);
    const response = await fetch(`/api/blog?${query}`, body === undefined ? {} : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (response.status === 401) login.hidden = false;
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
}

function fieldLine(name) {
    return new RegExp(`^${name}[ \\t]*=[ \\t]*(.*)$`, 'm');
}

function loadArticle({ text, sha }) {
    const match = text.match(/^\+\+\+[ \t]*\r?\n([\s\S]*?)^\+\+\+[ \t]*(?:\r?\n|$)([\s\S]*)/m);
    if (!match || match.index !== 0) throw new Error('This editor requires TOML front matter.');
    originalHeader = match[1].replace(/\r\n/g, '\n').trimEnd();
    articleSha = sha;
    field('title').value = JSON.parse(originalHeader.match(fieldLine('title'))[1]);
    field('date').value = originalHeader.match(fieldLine('date'))[1].replace(/^"/, '').slice(0, 10);
    for (const name of ['tags', 'categories']) {
        const value = originalHeader.match(fieldLine(name))?.[1];
        field(name).value = value ? JSON.parse(value).join(', ') : '';
    }
    field('filename').value = editPath.slice('content/posts/'.length, -3);
    editor.value(match[2].replace(/^\r?\n/, ''));
}

function postHeader(values) {
    let header = originalHeader || 'draft = false';
    for (const [name, value] of Object.entries(values)) {
        const line = `${name} = ${JSON.stringify(value)}`;
        const pattern = fieldLine(name);
        header = pattern.test(header) ? header.replace(pattern, () => line) : `${header}\n${line}`;
    }
    return header;
}

function fileBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('Could not read the pasted image.'));
        reader.readAsDataURL(blob);
    });
}

async function uploadPastedImages() {
    let text = editor.value();
    for (const [, blobUrl] of text.matchAll(/!\[[^\]]*\]\((blob:[^)]+)\)/g)) {
        if (!text.includes(blobUrl)) continue;
        const image = pendingImages.get(blobUrl);
        if (!image) throw new Error('Paste the image again before publishing.');
        showStatus('Uploading image…');
        const { url } = await blog('image', { type: image.type, content: await fileBase64(image) });
        text = text.replaceAll(blobUrl, url);
        editor.value(text);
        URL.revokeObjectURL(blobUrl);
        pendingImages.delete(blobUrl);
    }
    return text;
}

async function publish(event) {
    event.preventDefault();
    const title = field('title').value.trim();
    const filename = field('filename').value.trim() || title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    const date = field('date').value;
    if (!title || !filename || !date) return showStatus('Enter a title, filename and date.', true);
    const values = { title, date };
    if (!articleSha) values.description = `${title} - Lens Note`;
    for (const name of ['tags', 'categories']) {
        const items = field(name).value.split(',').map((item) => item.trim()).filter(Boolean);
        if (items.length || fieldLine(name).test(originalHeader)) values[name] = items;
    }

    submit.disabled = true;
    try {
        const content = await uploadPastedImages();
        const header = postHeader(values);
        const path = editPath || `content/posts/${filename}.md`;
        const { sha } = await blog('article', { path, text: `+++\n${header}\n+++\n\n${content}`, sha: articleSha });
        articleSha = sha;
        history.replaceState(null, '', `/admin/?edit=${encodeURIComponent(path)}`);
        login.href = `/api/blog?action=login&edit=${encodeURIComponent(path)}`;
        showStatus('Saved to GitHub. Vercel will publish the change after the build.');
        if (!editPath) {
            field('filename').value = filename;
            field('filename').readOnly = true;
        }
        originalHeader = header;
        submit.textContent = 'Save Changes';
    } catch (error) {
        showStatus(error.message, true);
    } finally {
        submit.disabled = false;
    }
}

function initEditor() {
    editorSection.hidden = false;
    editor = new EasyMDE({
        element: field('content'),
        spellChecker: false,
        autosave: { enabled: true, delay: 5000, uniqueId: editPath || 'lens-blog-editor' },
        toolbar: ['bold', 'italic', 'heading', '|', 'quote', 'unordered-list', 'ordered-list', '|', 'link', 'image', 'code', '|', 'undo', 'redo', '|', 'preview', 'side-by-side', 'fullscreen', '|', 'guide'],
        status: false,
        minHeight: '300px',
        placeholder: '# Write your article here…',
    });
    const highlight = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue;
                const blocks = node.matches('pre code') ? [node] : node.querySelectorAll('pre code');
                for (const block of blocks) if (!block.dataset.highlighted) globalThis.hljs?.highlightElement(block);
            }
        }
    });
    highlight.observe(document.body, { childList: true, subtree: true });
    field('date').valueAsDate = new Date();
    editor.codemirror.on('paste', (codeMirror, event) => {
        const image = [...event.clipboardData.files].find((file) => /^image\/(png|jpeg|gif|webp)$/.test(file.type));
        if (!image) return;
        event.preventDefault();
        if (image.size > 3_000_000) return showStatus('Pasted images must be 3 MB or smaller.', true);
        const blobUrl = URL.createObjectURL(image);
        pendingImages.set(blobUrl, image);
        codeMirror.replaceSelection(`\n![image](${blobUrl})\n`);
    });
}

async function init() {
    try {
        const session = await blog('session');
        field('account').textContent = `Signed in as ${session.login}`;
        field('logout').hidden = false;
        field('login-panel').hidden = false;
        initEditor();
        if (editPath) loadArticle(await blog('article', undefined, editPath));
        submit.disabled = false;
    } catch (error) {
        field('login-panel').hidden = false;
        if (page.searchParams.has('login_error')) showStatus('GitHub login failed. Sign in as lens365 and try again.', true);
        else if (login.hidden) showStatus(error.message, true);
    }
}

field('logout').addEventListener('click', async () => {
    try {
        await blog('logout', {});
        location.reload();
    } catch (error) {
        showStatus(error.message, true);
    }
});
editorSection.addEventListener('submit', publish);
init();
