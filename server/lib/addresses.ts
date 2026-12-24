/** Addresses at the root of the site that pages and share links can't take. */
const RESERVED = new Set([
	"admin",
	"api",
	"files",
	"media",
	"setup",
	"sign-in",
	"my-learning",
	"courses",
	"certificates",
	"verify",
	"unsubscribe",
	"before-your-call",
	"b",
	"robots.txt",
	"sitemap.xml",
	"favicon.ico",
	"assets",
	"cdn-cgi",
]);

/** The site's own pages, and every two-letter address: any of them can become a language's prefix. */
export function isReservedAddress(slug: string): boolean {
	return RESERVED.has(slug) || /^[a-z]{2}$/.test(slug);
}
