// A small fake bike-shop website. It logs every page shown and every form sent, so a check
// can read what happened instead of looking at pixels.
import {appendFileSync} from 'node:fs';
import {createServer} from 'node:http';

const log = (entry) => appendFileSync('/tmp/site.jsonl', `${JSON.stringify(entry)}\n`);

const towns = ['Alder Bay', 'Ashford', 'Birchwood', 'Bridgeport', 'Brookfield', 'Cedar Falls', 'Clearwater', 'Dover', 'Eastgate', 'Elmhurst', 'Fairview', 'Glenwood', 'Greenville', 'Hillcrest', 'Kingston', 'Lakewood', 'Maple Grove', 'Milton', 'Northfield', 'Oak Park', 'Oakdale', 'Oakland', 'Oakridge', 'Pinehurst', 'Riverside', 'Salem', 'Springfield', 'Summit', 'Westbrook', 'Woodstock'];
const slug = (name) => name.toLowerCase().replaceAll(' ', '-');

const page = (title, body) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>${title} - Harbor Cycles</title>
<style>
	body { font: 17px "DejaVu Sans", sans-serif; margin: 0; color: #222; background: #fff; }
	header { background: #234; padding: 18px 60px; } header a { color: #fff; margin-right: 36px; text-decoration: none; } header b { color: #fc6; margin-right: 60px; }
	main { max-width: 860px; margin: 30px auto; padding: 0 30px 80px; }
	.card { border: 1px solid #ccc; border-radius: 6px; padding: 16px 20px; margin: 12px 0; }
	nav.tabs a { display: inline-block; padding: 10px 18px; border: 1px solid #ccc; margin-right: 6px; }
	label, legend { display: block; margin: 22px 0 6px; font-weight: bold; } fieldset { border: 0; padding: 0; margin: 0; }
	fieldset label, label.inline { font-weight: normal; margin: 8px 0; }
	input[type=text], input[type=email], select, textarea { font: inherit; padding: 8px; width: 420px; }
	button { font: inherit; padding: 12px 28px; margin-top: 26px; } td { padding: 6px 30px 6px 0; }
</style>
<header><b>Harbor Cycles</b><a href="/">Home</a><a href="/repairs">Repairs</a><a href="/stores">Stores</a><a href="/workshops">Workshops</a></header>
<main><h1>${title}</h1>${body}</main>
<script>addEventListener('pageshow', () => navigator.sendBeacon('/log', location.pathname));</script>
</html>`;

const signup = `<form method="post" action="/workshops/signup">
	<label for="name">Full name</label><input type="text" id="name" name="name">
	<label for="email">Email</label><input type="email" id="email" name="email">
	<label for="workshop">Workshop</label><select id="workshop" name="workshop">
		<option value="">Choose one</option>${['Brake basics', 'Fix a flat', 'Gear tuning', 'Wheel building', 'Winter care'].map((name) => `<option>${name}</option>`).join('')}</select>
	<fieldset><legend>Experience</legend>${['First time', 'Some', 'A lot'].map((level) => `<label><input type="radio" name="experience" value="${level}"> ${level}</label>`).join('')}</fieldset>
	<label for="notes">Anything we should know?</label><textarea id="notes" name="notes" rows="4"></textarea>
	<label class="inline"><input type="checkbox" name="tools" value="yes"> I need to borrow tools</label>
	<label class="inline"><input type="checkbox" name="newsletter" value="yes" checked> Send me the newsletter</label>
	<button>Sign up</button>
</form>`;

const pages = {
	'/': () => page('Welcome', '<p>Bikes, parts and repairs since 1982.</p><div class="card">Our <a href="/repairs">repair desk</a> fixes most bikes in two days.</div><div class="card">Find <a href="/stores">a store near you</a>.</div><div class="card">Learn to fix your own bike at <a href="/workshops">a workshop</a>.</div>'),
	'/repairs': () => page('Repairs', '<p>Bring your bike to any store. No booking needed.</p>'),
	'/stores': () => page('Stores', towns.map((town) => `<div class="card"><a href="/stores/${slug(town)}">${town}</a><br>Sales and repairs</div>`).join('')),
	'/workshops': () => page('Workshops', '<p>Two hours, small groups, every Saturday.</p><p><a href="/workshops/signup">Sign up for a workshop</a></p>'),
	'/workshops/signup': () => page('Workshop sign-up', signup),
	'/workshops/thanks': () => page('Thank you', '<p>You are signed up. See you on Saturday.</p>'),
};
for (const town of towns) {
	const base = `/stores/${slug(town)}`;
	const tabs = `<nav class="tabs"><a href="${base}">Overview</a><a href="${base}/hours">Opening hours</a><a href="${base}/services">Services</a></nav>`;
	pages[base] = () => page(town, `${tabs}<p>Our ${town} store sells bikes and parts and does repairs.</p>`);
	pages[`${base}/hours`] = () => page(town, `${tabs}<h2>Opening hours</h2><table><tr><td>Monday to Friday<td>9:00 to 18:00<tr><td>Saturday<td>10:00 to 16:00<tr><td>Sunday<td>Closed</table>`);
	pages[`${base}/services`] = () => page(town, `${tabs}<h2>Services</h2><p>Tune-ups, wheel building and fitting.</p>`);
}

createServer(async (request, response) => {
	const {pathname} = new URL(request.url, 'http://localhost');
	const body = request.method === 'POST' ? Buffer.concat(await request.toArray()).toString() : '';
	if (pathname === '/log') {
		log({shown: body});
		response.writeHead(204).end();
	} else if (request.method === 'POST') {
		log({sent: Object.fromEntries(new URLSearchParams(body))});
		response.writeHead(303, {location: '/workshops/thanks'}).end();
	} else {
		const render = pages[pathname];
		response.writeHead(render ? 200 : 404, {'content-type': 'text/html; charset=utf-8'});
		response.end(render ? render() : page('Not found', '<p>There is no page here.</p>'));
	}
}).listen(8000, '127.0.0.1');
