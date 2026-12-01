// After a logout, /oauth/authorize asks before going to VATSIM: VATSIM may
// still have the person logged in, and would send them straight back.
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { html } from 'hono/html';
import { SESSION_LIFETIME_MS } from '../sessions/domain';

/** Remembers, in this browser, that its last act was to log out. */
const COOKIE = 'logged_out';

export function rememberLogout(c: Context): void {
	setCookie(c, COOKIE, '1', {
		prefix: 'host',
		httpOnly: true,
		sameSite: 'Lax',
		maxAge: SESSION_LIFETIME_MS / 1000
	});
}

export function forgetLogout(c: Context): void {
	deleteCookie(c, COOKIE, { prefix: 'host' });
}

/** True when this browser logged out and its button hasn't been pressed. */
export function needsSignInPrompt(c: Context): boolean {
	return getCookie(c, COOKIE, 'host') !== undefined && c.req.query('continue') !== '1';
}

/** The button is a link to this same request: a form's CSP would block the redirects that follow. */
export function signInPrompt(c: Context) {
	const here = new URL(c.req.url);
	here.searchParams.set('continue', '1');
	c.header('Cache-Control', 'no-store');
	c.header('Referrer-Policy', 'no-referrer');
	c.header(
		'Content-Security-Policy',
		"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
	);
	return c.html(
		html`<!doctype html>
			<html lang="en">
				<head>
					<meta charset="utf-8" />
					<meta name="viewport" content="width=device-width, initial-scale=1" />
					<meta name="color-scheme" content="light dark" />
					<title>Sign in | Indy Center</title>
					<style>
						body {
							display: grid;
							place-content: center;
							min-height: 100vh;
							margin: 0;
							padding: 1rem;
							box-sizing: border-box;
							text-align: center;
							font-family: system-ui, sans-serif;
						}
						a {
							display: inline-block;
							padding: 0.75rem 1.5rem;
							border-radius: 0.375rem;
							background: #1d4ed8;
							color: #fff;
							font-weight: 600;
							text-decoration: none;
						}
						a:focus-visible {
							outline: 3px solid;
							outline-offset: 3px;
						}
					</style>
				</head>
				<body>
					<main>
						<h1>Indy Center</h1>
						<p>You're signed out.</p>
						<a href="${here.pathname + here.search}">Sign in with VATSIM</a>
					</main>
				</body>
			</html>`
	);
}
