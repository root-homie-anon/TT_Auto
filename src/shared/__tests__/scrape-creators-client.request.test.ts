import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { ScrapeCreatorsClient, ScrapeCreatorsError } from '../scrape-creators-client.js';

// The request() retry loop is fetch-coupled, so config + fetch are faked at the
// boundary and the loop is driven through the public search/detail/review methods.
// baseUrl + region are pinned here so URL assertions are deterministic regardless
// of the real config.json on disk.
const BASE_URL = 'https://api.example.test';
const REGION = 'US';

vi.mock('../config.js', () => ({
  loadConfig: () => ({
    sources: { scrapeCreators: { baseUrl: BASE_URL, searchRegion: REGION } },
  }),
}));

interface FakeResponse {
  ok: boolean;
  status: number;
  statusText: string;
  json: () => Promise<unknown>;
}

function res(status: number, body: unknown = {}): FakeResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `Status ${status}`,
    json: () => Promise.resolve(body),
  };
}

const okSearch = { success: true, query: 'q', total_products: 0, products: [] };

let fetchMock: ReturnType<typeof vi.fn>;

/** First fetch call args, asserted present — the caller has already awaited a request. */
function firstCall(): [string, RequestInit] {
  const call = fetchMock.mock.calls[0];
  if (!call) throw new Error('expected fetch to have been called');
  return [call[0] as string, call[1] as RequestInit];
}

beforeEach(() => {
  process.env['SCRAPECREATORS_API_KEY'] = 'test-key';
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env['SCRAPECREATORS_API_KEY'];
});

describe('ScrapeCreatorsClient constructor', () => {
  it('throws when the api key env var is missing', () => {
    delete process.env['SCRAPECREATORS_API_KEY'];
    expect(() => new ScrapeCreatorsClient()).toThrow('SCRAPECREATORS_API_KEY');
  });
});

describe('ScrapeCreatorsClient.request — success path', () => {
  it('returns the parsed json body on a first-attempt 200', async () => {
    fetchMock.mockResolvedValueOnce(res(200, okSearch));
    const client = new ScrapeCreatorsClient();

    const data = await client.searchProducts('collagen');

    expect(data).toEqual(okSearch);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends the api key header and GET method', async () => {
    fetchMock.mockResolvedValueOnce(res(200, okSearch));
    const client = new ScrapeCreatorsClient();

    await client.searchProducts('collagen');

    const [, init] = firstCall();
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('test-key');
  });

  it('builds the search URL with query, page, and region params', async () => {
    fetchMock.mockResolvedValueOnce(res(200, okSearch));
    const client = new ScrapeCreatorsClient();

    await client.searchProducts('vitamin c', 2);

    const [url] = firstCall();
    expect(url).toContain(`${BASE_URL}/v1/tiktok/shop/search`);
    expect(url).toContain('query=vitamin+c');
    expect(url).toContain('page=2');
    expect(url).toContain(`region=${REGION}`);
  });

  it('adds get_related_videos=true when includeVideos is set', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { success: true }));
    const client = new ScrapeCreatorsClient();

    await client.getProductDetails('https://shop/p', true);

    expect(firstCall()[0]).toContain('get_related_videos=true');
  });

  it('omits get_related_videos when includeVideos is false', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { success: true }));
    const client = new ScrapeCreatorsClient();

    await client.getProductDetails('https://shop/p', false);

    expect(firstCall()[0]).not.toContain('get_related_videos');
  });

  it('routes reviews to the reviews endpoint with the product id', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { success: true }));
    const client = new ScrapeCreatorsClient();

    await client.getProductReviews('prod-42', 3);

    const [url] = firstCall();
    expect(url).toContain('/v1/tiktok/shop/product/reviews');
    expect(url).toContain('product_id=prod-42');
    expect(url).toContain('page=3');
  });
});

describe('ScrapeCreatorsClient.request — non-retryable errors', () => {
  it('throws immediately without retrying on a 404', async () => {
    fetchMock.mockResolvedValueOnce(res(404));
    const client = new ScrapeCreatorsClient();

    await expect(client.getProductReviews('prod-1')).rejects.toBeInstanceOf(ScrapeCreatorsError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws immediately without retrying on a 400', async () => {
    fetchMock.mockResolvedValueOnce(res(400));
    const client = new ScrapeCreatorsClient();

    await expect(client.searchProducts('q')).rejects.toBeInstanceOf(ScrapeCreatorsError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces the status code and endpoint on the thrown error', async () => {
    fetchMock.mockResolvedValueOnce(res(403));
    const client = new ScrapeCreatorsClient();

    await expect(client.getProductReviews('prod-1')).rejects.toMatchObject({
      name: 'ScrapeCreatorsError',
      statusCode: 403,
      endpoint: '/v1/tiktok/shop/product/reviews',
    });
  });
});

describe('ScrapeCreatorsClient.request — retryable errors', () => {
  it.each([429, 500, 502, 503, 504])(
    'retries a %i then returns data when the next attempt succeeds',
    async (code) => {
      fetchMock.mockResolvedValueOnce(res(code)).mockResolvedValueOnce(res(200, okSearch));
      const client = new ScrapeCreatorsClient();

      const p = client.searchProducts('q');
      await vi.runAllTimersAsync();

      await expect(p).resolves.toEqual(okSearch);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('exhausts all three attempts then throws the last error', async () => {
    fetchMock.mockResolvedValue(res(500));
    const client = new ScrapeCreatorsClient();

    const p = client.searchProducts('q');
    const assertion = expect(p).rejects.toMatchObject({
      name: 'ScrapeCreatorsError',
      statusCode: 500,
    });
    await vi.runAllTimersAsync();
    await assertion;

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('recovers on the third attempt after two retryable failures', async () => {
    fetchMock
      .mockResolvedValueOnce(res(503))
      .mockResolvedValueOnce(res(503))
      .mockResolvedValueOnce(res(200, okSearch));
    const client = new ScrapeCreatorsClient();

    const p = client.searchProducts('q');
    await vi.runAllTimersAsync();

    await expect(p).resolves.toEqual(okSearch);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('backs off exponentially — 1000ms before attempt 2, 2000ms before attempt 3', async () => {
    fetchMock
      .mockResolvedValueOnce(res(503))
      .mockResolvedValueOnce(res(503))
      .mockResolvedValueOnce(res(200, okSearch));
    const client = new ScrapeCreatorsClient();

    const p = client.searchProducts('q');

    // First attempt fires synchronously-ish; drain the initial fetch microtask.
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 999ms is not enough for the first 1000ms backoff.
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Crossing 1000ms triggers attempt 2.
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second backoff is 2000ms — 1999ms is still short.
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Crossing 2000ms triggers attempt 3.
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await expect(p).resolves.toEqual(okSearch);
  });

  it('does not sleep after the final failed attempt', async () => {
    // Three 500s: two backoffs (1000 + 2000 = 3000ms) then throw, no trailing sleep.
    fetchMock.mockResolvedValue(res(500));
    const client = new ScrapeCreatorsClient();

    const p = client.searchProducts('q');
    const assertion = expect(p).rejects.toBeInstanceOf(ScrapeCreatorsError);
    await vi.advanceTimersByTimeAsync(3000);
    await assertion;

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
