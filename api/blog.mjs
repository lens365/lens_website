import { createHash, createHmac, randomBytes, randomUUID, sign, timingSafeEqual } from 'node:crypto';

const site = 'https://lens-website-theta.vercel.app';
const callback = `${site}/api/blog`;
const owner = { id: 182338280, login: 'lens365' };
const repository = '/repos/lens365/lens_website';
const branch = 'main';
const stateCookie = '__Host-lens-blog-oauth';
const sessionCookie = '__Host-lens-blog-session';
const imageTypes = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const responseHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

function json(data, status = 200, headers = {}) {
    return Response.json(data, { status, headers: { ...responseHeaders, ...headers } });
}

function redirect(location, cookies = []) {
    const headers = new Headers({ ...responseHeaders, Location: location });
    for (const cookie of cookies) headers.append('Set-Cookie', cookie);
    return new Response(null, { status: 303, headers });
}

function cookie(name, value, seconds) {
    return `${name}=${value}; Max-Age=${seconds}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

function mac(name, data) {
    return createHmac('sha256', process.env.BLOG_GITHUB_CLIENT_SECRET).update(`${name}.${data}`).digest();
}

function signedCookie(name, data, seconds) {
    const payload = Buffer.from(JSON.stringify({ ...data, expiresAt: Date.now() + seconds * 1000 })).toString('base64url');
    return cookie(name, `${payload}.${mac(name, payload).toString('base64url')}`, seconds);
}

function readCookie(request, name) {
    const entry = request.headers.get('cookie')?.split(/;\s*/).find((part) => part.startsWith(`${name}=`));
    const [payload, signature] = (entry?.slice(name.length + 1) ?? '').split('.');
    if (!signature) return null;
    const expected = mac(name, payload);
    const provided = Buffer.from(signature, 'base64url');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.expiresAt > Date.now() ? data : null;
}

function isPostPath(path) {
    return typeof path === 'string' && /^content\/posts\/(?![._])[^/\\\u0000-\u001f]{1,200}\.md$/u.test(path);
}

function adminUrl(edit, error) {
    const url = new URL('/admin/', site);
    if (edit) url.searchParams.set('edit', edit);
    if (error) url.searchParams.set('login_error', '1');
    return url.href;
}

async function github(path, token, method = 'GET', body) {
    return fetch(`https://api.github.com${path}`, {
        method,
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
    });
}

function startLogin(url) {
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const edit = url.searchParams.get('edit');
    const authorization = new URL('https://github.com/login/oauth/authorize');
    authorization.search = new URLSearchParams({
        client_id: process.env.BLOG_GITHUB_CLIENT_ID,
        redirect_uri: callback,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
    });
    return redirect(authorization.href, [signedCookie(stateCookie, { state, verifier, edit: isPostPath(edit) ? edit : null }, 600)]);
}

async function finishLogin(request, url) {
    const state = readCookie(request, stateCookie);
    const clearState = cookie(stateCookie, '', 0);
    const failure = () => redirect(adminUrl(state?.edit, true), [clearState]);
    const code = url.searchParams.get('code');
    if (!code || !state || state.state !== url.searchParams.get('state')) return failure();

    const response = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            client_id: process.env.BLOG_GITHUB_CLIENT_ID,
            client_secret: process.env.BLOG_GITHUB_CLIENT_SECRET,
            code,
            redirect_uri: callback,
            code_verifier: state.verifier,
        }),
        signal: AbortSignal.timeout(15_000),
    });
    const { access_token } = await response.json();
    if (!response.ok || !access_token) return failure();
    const identity = await github('/user', access_token);
    if (!identity.ok || (await identity.json()).id !== owner.id) return failure();

    return redirect(adminUrl(state.edit), [clearState, signedCookie(sessionCookie, { userId: owner.id }, 60 * 60 * 24 * 7)]);
}

async function installationToken() {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iss: process.env.BLOG_GITHUB_CLIENT_ID, iat: now - 60, exp: now + 540 })).toString('base64url');
    const unsigned = `${header}.${payload}`;
    const privateKey = process.env.BLOG_GITHUB_PRIVATE_KEY.replace(/\\n/g, '\n');
    const jwt = `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
    const installation = await github(`${repository}/installation`, jwt);
    if (!installation.ok) throw new Error('App installation unavailable');
    const { id } = await installation.json();
    const credentials = await github(`/app/installations/${id}/access_tokens`, jwt, 'POST', {
        repositories: ['lens_website'], permissions: { contents: 'write' },
    });
    if (!credentials.ok) throw new Error('App credentials unavailable');
    return (await credentials.json()).token;
}

function contentsPath(path) {
    return `${repository}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
}

async function readArticle(path) {
    if (!isPostPath(path)) return json({ error: 'Invalid article path.' }, 400);
    const file = await github(`${contentsPath(path)}?ref=${branch}`, await installationToken());
    if (file.status === 404) return json({ error: 'Article not found.' }, 404);
    if (!file.ok) throw new Error('GitHub read failed');
    const { content, sha, type } = await file.json();
    if (type !== 'file' || typeof content !== 'string') return json({ error: 'Unsupported article file.' }, 422);
    return json({ text: Buffer.from(content, 'base64').toString('utf8'), sha });
}

async function writeFile(path, content, message, sha) {
    return github(contentsPath(path), await installationToken(), 'PUT', { message, content, branch, sha });
}

async function saveArticle({ path, text, sha }) {
    if (!isPostPath(path) || typeof text !== 'string' || !text.startsWith('+++\n') ||
        Buffer.byteLength(text) > 1_000_000 || (sha !== undefined && (typeof sha !== 'string' || !/^[a-f\d]{40}$/u.test(sha)))) {
        return json({ error: 'Invalid article.' }, 400);
    }
    const filename = path.slice('content/posts/'.length, -3);
    const result = await writeFile(path, Buffer.from(text).toString('base64'), `post: ${sha ? 'update' : 'add'} ${filename}`, sha);
    if (result.status === 409 || result.status === 422) {
        return json({ error: 'This filename already exists or the article changed. Choose a new name or reload the existing article.' }, 409);
    }
    if (!result.ok) throw new Error('GitHub write failed');
    return json({ sha: (await result.json()).content.sha });
}

async function uploadImage({ type, content }) {
    const extension = Object.hasOwn(imageTypes, type) ? imageTypes[type] : null;
    if (!extension || typeof content !== 'string' || !content || content.length > 4_000_000 ||
        !/^[a-z\d+/]+={0,2}$/iu.test(content) || content.length % 4) {
        return json({ error: 'Use a PNG, JPEG, GIF, or WebP image up to 3 MB.' }, 400);
    }
    const filename = `image-${randomUUID()}.${extension}`;
    const result = await writeFile(`static/images/${filename}`, content, `upload image: ${filename}`);
    if (!result.ok) throw new Error('GitHub image upload failed');
    return json({ url: `/images/${filename}` });
}

export default {
    async fetch(request) {
        const url = new URL(request.url);
        const isCallback = url.searchParams.has('code') || url.searchParams.has('error');
        const action = url.searchParams.get('action') ?? (isCallback ? 'callback' : null);
        if (!process.env.BLOG_GITHUB_CLIENT_ID || !process.env.BLOG_GITHUB_CLIENT_SECRET || !process.env.BLOG_GITHUB_PRIVATE_KEY) {
            return json({ error: 'GitHub login has not been configured for this deployment.' }, 503);
        }
        try {
            if (request.method === 'GET' && action === 'login') return startLogin(url);
            if (request.method === 'GET' && action === 'callback') return await finishLogin(request, url);
            const session = readCookie(request, sessionCookie);
            if (session?.userId !== owner.id) return json({ error: 'Sign in with GitHub first.' }, 401);
            if (request.method === 'GET' && action === 'session') return json({ login: owner.login });
            if (request.method === 'GET' && action === 'article') return await readArticle(url.searchParams.get('path'));
            if (request.method !== 'POST') return json({ error: 'Unknown blog action.' }, 405);
            if (request.headers.get('origin') !== site) return json({ error: 'Request origin is not allowed.' }, 403);
            if (action === 'logout') return json({}, 200, { 'Set-Cookie': cookie(sessionCookie, '', 0) });
            const body = await request.json().catch(() => null);
            if (!body || typeof body !== 'object') return json({ error: 'Invalid request.' }, 400);
            if (action === 'article') return await saveArticle(body);
            if (action === 'image') return await uploadImage(body);
            return json({ error: 'Unknown blog action.' }, 404);
        } catch {
            if (action === 'callback') return redirect(adminUrl(null, true), [cookie(stateCookie, '', 0)]);
            return json({ error: 'GitHub request failed. Check the app installation or try again.' }, 502);
        }
    },
};
