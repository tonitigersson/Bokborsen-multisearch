
/**
 * Bokbörsen samköp – Cloudflare Worker
 * Första testversionen av sökservern.
 */
const ORIGIN = "https://www.bokborsen.se";
const MAX_BOOKS = 12;
const MAX_RESULTS = 30;

export default {
  async fetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method !== "POST") {
      return json({ error: "Använd POST för att söka." }, 405, cors);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Kunde inte läsa sökbegäran." }, 400, cors);
    }

    const books = (Array.isArray(body.books) ? body.books : [])
      .map(b => ({
        title: clean(b.title),
        author: clean(b.author)
      }))
      .filter(b => b.title)
      .slice(0, MAX_BOOKS);

    if (!books.length) {
      return json({ error: "Ange minst en boktitel." }, 400, cors);
    }

    const sellerMap = new Map();
    const diagnostics = [];

    for (const book of books) {
      const params = new URLSearchParams({
        q: "",
        qa: book.author,
        qt: book.title,
        qi: "",
        qs: "",
        _p: "1"
      });

      const url = `${ORIGIN}/?${params.toString()}`;

      try {
        const response = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0",
            "Accept": "text/html",
            "Accept-Language": "sv-SE,sv;q=0.9"
          },
          redirect: "follow"
        });

        if (!response.ok) {
          diagnostics.push({
            title: book.title,
            status: response.status,
            parsed: 0
          });
          continue;
        }

        const html = await response.text();
        const listings = parseListings(html);

        diagnostics.push({
          title: book.title,
          status: response.status,
          parsed: listings.length
        });

        for (const listing of listings.slice(0, MAX_RESULTS)) {
          if (!listing.seller || !listing.url) continue;

          const key = normalize(listing.seller);

          if (!sellerMap.has(key)) {
            sellerMap.set(key, {
              name: listing.seller,
              books: []
            });
          }

          const seller = sellerMap.get(key);

          if (!seller.books.some(
            item => item.requestedTitle === book.title
          )) {
            seller.books.push({
              title: listing.title || book.title,
              requestedTitle: book.title,
              price: listing.price || "Visa annons",
              url: listing.url
            });
          }
        }
      } catch (error) {
        diagnostics.push({
          title: book.title,
          error: String(error),
          parsed: 0
        });
      }
    }

    const sellers = [...sellerMap.values()].sort(
      (a, b) =>
        b.books.length - a.books.length ||
        a.name.localeCompare(b.name, "sv")
    );

    return json({
      sellers,
      searchedBooks: books.length,
      diagnostics,
      note: "Första testversionen. Kontrollera träffarnas relevans."
    }, 200, cors);
  }
};

function parseListings(html) {
  const marker =
    /<[^>]+class=["'][^"']*single-product[^"']*["']/ig;

  const starts = [...html.matchAll(marker)].map(m => m.index);
  const found = [];

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const end = starts[i + 1] ?? Math.min(html.length, start + 30000);
    const card = html.slice(start, end);

    const linkMatch = card.match(
      /<a\b[^>]*href=["']([^"']*\/view\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/i
    );

    if (!linkMatch) continue;

    const href = decode(linkMatch[1]);
    const title = textOnly(linkMatch[2]);
    const text = textOnly(card);

    const sellerMatch = text.match(
      /Säljare\s*:\s*(.+?)(?=\s+(?:\d+[,.]?\d*\s*(?:SEK|kr)|Inrikes\s+enhetsfrakt|Utrikes\s+enhetsfrakt)|$)/i
    );

    const priceMatch = text.match(
      /(?:^|\s)(\d+[,.]?\d*)\s*(SEK|kr)(?:\s|$)/i
    );

    if (!sellerMatch) continue;

    found.push({
      title: title || "",
      seller: sellerMatch[1].trim(),
      price: priceMatch
        ? `${priceMatch[1]} ${priceMatch[2]}`
        : "",
      url: href.startsWith("http")
        ? href
        : new URL(href, ORIGIN).toString()
    });
  }

  return found;
}

function textOnly(value) {
  return decode(
    value
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
  ).replace(/\s+/g, " ").trim();
}

function decode(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) =>
      String.fromCodePoint(Number(n))
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCodePoint(parseInt(n, 16))
    );
}

function clean(value) {
  return String(value || "").trim().slice(0, 180);
}

function normalize(value) {
  return value.toLocaleLowerCase("sv-SE")
    .replace(/\s+/g, " ").trim();
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...cors
    }
  });
}
