import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDb } from '../../src/db';
import { authorizationCodes, clients, sessions, users } from '../../src/schema';
import { upsertFromVatsim } from '../../src/users/domain';
import { createSession } from '../../src/sessions/domain';
import { makeVatsimProfile } from '../helpers/fixtures';

const REDIRECT = 'https://charts.flyindycenter.com/kind?tab=charts';
const LOGGED_OUT = '__Host-logged_out=1';

function authorize(cookie: string, extra: Record<string, string> = {}): Promise<Response> {
	const query = new URLSearchParams({
		response_type: 'code',
		client_id: 'charts',
		redirect_uri: REDIRECT,
		...extra
	});
	return exports.default.fetch(`https://id.flyindycenter.com/oauth/authorize?${query}`, {
		redirect: 'manual',
		headers: { Cookie: cookie }
	});
}

function setCookie(res: Response, name: string): string | undefined {
	return res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
}

/** The address the page's button goes to. */
async function buttonUrl(res: Response): Promise<URL> {
	const href = (await res.text()).match(/<a href="([^"]*)"/)?.[1];
	return new URL(href!.replaceAll('&amp;', '&'), 'https://id.flyindycenter.com');
}

beforeEach(async () => {
	const db = makeDb(env.DB);
	await db.delete(authorizationCodes);
	await db.delete(sessions);
	await db.delete(users);
	await db.delete(clients);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('signing in after a logout', () => {
	it('logging out is remembered', async () => {
		const res = await exports.default.fetch(
			'https://id.flyindycenter.com/logout?return_url=' +
				encodeURIComponent('https://charts.flyindycenter.com/'),
			{ redirect: 'manual' }
		);
		const cookie = setCookie(res, '__Host-logged_out');
		expect(cookie).toContain('__Host-logged_out=1');
		expect(cookie).toContain('HttpOnly');
		expect(cookie).toContain('Secure');
		expect(cookie).toContain('SameSite=Lax');
	});

	it('shows a page with a button instead of going to VATSIM', async () => {
		const res = await authorize(LOGGED_OUT);
		expect(res.status).toBe(200);
		expect(res.headers.get('Location')).toBeNull();
		expect(res.headers.get('Content-Type')).toContain('text/html');
		expect(res.headers.get('Cache-Control')).toBe('no-store');
		expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
		expect(setCookie(res, '__Host-oauth_state')).toBeUndefined();
		expect(await res.text()).toContain('Sign in with VATSIM');
	});

	it('the button goes on to VATSIM with the same request', async () => {
		const state = 'a&b="c"<d>';
		const url = await buttonUrl(await authorize(LOGGED_OUT, { state }));
		const res = await exports.default.fetch(url.href, {
			redirect: 'manual',
			headers: { Cookie: LOGGED_OUT }
		});
		expect(res.status).toBe(302);
		expect(new URL(res.headers.get('Location')!).origin).toBe('https://auth.vatsim.net');
		const returnCookie = setCookie(res, '__Host-oauth_return')!.split(';')[0]!;
		expect(JSON.parse(decodeURIComponent(returnCookie.split('=')[1]!))).toEqual({
			redirectUri: REDIRECT,
			clientId: 'charts',
			state
		});
		// Giving up at VATSIM isn't signing in: the next try asks again.
		expect(setCookie(res, '__Host-logged_out')).toBeUndefined();
	});

	it('puts nothing from the request into the page unescaped', async () => {
		const res = await authorize(LOGGED_OUT, { state: '"><script>alert(1)</script>' });
		expect(await res.text()).not.toContain('<script');
	});

	it('still refuses a disallowed redirect_uri', async () => {
		const res = await authorize(LOGGED_OUT, { redirect_uri: 'https://evil.com/' });
		expect(res.status).toBe(400);
	});

	it('answers a silent check as before', async () => {
		const res = await authorize(LOGGED_OUT, { prompt: 'none' });
		expect(res.status).toBe(302);
		expect(new URL(res.headers.get('Location')!).searchParams.get('error')).toBe('login_required');
	});

	it('does not ask someone who has a session', async () => {
		const db = makeDb(env.DB);
		const { cid } = await upsertFromVatsim(db, makeVatsimProfile({ cid: '1' }));
		const { token } = await createSession(db, cid);
		const res = await authorize(`${LOGGED_OUT}; __Host-identity_session=${token}`);
		expect(res.status).toBe(302);
		expect(new URL(res.headers.get('Location')!).searchParams.has('code')).toBe(true);
	});

	it('signing in forgets the logout', async () => {
		vi.spyOn(globalThis, 'fetch')
			.mockImplementationOnce(async () =>
				Response.json({ access_token: 'access_xyz', token_type: 'Bearer', expires_in: 3600 })
			)
			.mockImplementationOnce(async () =>
				Response.json({
					data: {
						cid: '999',
						personal: { name_first: 'Test', name_last: 'User', email: 'test@example.com' }
					}
				})
			);
		const request = encodeURIComponent(
			JSON.stringify({ redirectUri: REDIRECT, clientId: 'charts' })
		);
		const res = await exports.default.fetch(
			'https://id.flyindycenter.com/login/callback?code=auth_code&state=state_xyz',
			{
				redirect: 'manual',
				headers: {
					Cookie: `${LOGGED_OUT}; __Host-oauth_state=state_xyz; __Host-oauth_return=${request}`
				}
			}
		);
		expect(res.status).toBe(302);
		expect(setCookie(res, '__Host-logged_out')).toContain('Max-Age=0');
	});
});
