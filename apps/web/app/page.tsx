'use client';

import { useEffect, useState, useRef, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Link2,
  Sparkles,
  Menu,
  X,
  Star,
  ShieldCheck,
  Scale,
  Database,
  Moon,
  Sun,
  ChartNoAxesCombined,
  Printer,
  CheckCircle2,
  TriangleAlert,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';

const examples = [
  {
    name: 'Sony WH-1000XM5',
    description: 'Wireless Noise Canceling Headphones',
    photo: 'headphones',
    market: 'Amazon',
    rating: '4.5',
    reviews: 22,
    score: 86,
    high: 'Noise cancellation',
    low: 'Earcup warmth',
    summary:
      'Listeners praise the quiet ride and long battery life. Several mention warm earcups during extended sessions and touch controls that can be sensitive in cold weather.',
    aspects: [
      ['Battery life', 91],
      ['Audio quality', 89],
      ['Noise cancellation', 88],
      ['Comfort', 76],
    ],
  },
  {
    name: 'Nothing Phone (2a)',
    description: '5G Smartphone, 128 GB',
    photo: 'phone',
    market: 'Flipkart',
    rating: '4.3',
    reviews: 21,
    score: 81,
    high: 'Display quality',
    low: 'Gaming heat',
    summary:
      'Buyers like the bright display and all-day battery. The phone can run warm during longer gaming sessions, and camera results vary in low light.',
    aspects: [
      ['Display', 92],
      ['Battery life', 88],
      ['Camera', 78],
      ['Thermals', 66],
    ],
  },
];
const weights = [
  ['Customer experience', 35, 'Star ratings and sentiment in the review text.'],
  ['Aspect satisfaction', 25, 'How buyers rate specific product features.'],
  ['Consistency', 15, 'How closely buyer experiences agree.'],
  ['Recent experience', 15, 'Reviews from the past 90 days, when available.'],
  ['Evidence quality', 10, 'Review detail, completeness and originality.'],
] as const;
const faq = [
  [
    'Which product links can I use?',
    'Use a full Amazon India, US or UK product link or a Flipkart India product link. Shortened and search result links are not supported.',
  ],
  [
    'How is the Truth Score calculated?',
    'AI classifies review topics and sentiment. A fixed formula then combines five measures, so the same inputs produce the same score. Products need at least 10 qualified reviews to receive a score.',
  ],
  [
    'Can ProductTruth detect fake reviews?',
    'It flags patterns such as repeated phrases, bursts of reviews, and ratings that contradict the text. These signals are reasons to look closer, not proof that a review is fake.',
  ],
  [
    'Can I try it for free?',
    'Yes. Open either sample report without an account, or create a free account to run the complete sample pipeline and explore Data Lab. Live collection requires a configured browser provider and is subject to quotas.',
  ],
];

function Marketplace({ amazon = false }: { amazon?: boolean }) {
  return amazon ? (
    <span className="amazon">
      amazon
      <svg viewBox="0 0 50 10" aria-hidden="true">
        <path fill="#ff9900" d="M1 1Q22 12 43 2Q24 17 1 1M38 2Q43 -1 47 1Q48 5 43 8L45 3Z" />
      </svg>
    </span>
  ) : (
    <span className="flip">
      <i>Flipkart</i>
      <svg viewBox="0 0 25 26" width="20" aria-hidden="true">
        <path d="M7 7C7 -1 18 -1 18 7" fill="none" stroke="#2874ee" strokeWidth="2" />
        <rect y="5" width="24" height="20" rx="3" fill="#ffda21" />
        <path
          d="M17 10Q12 8 11 14H6L5 16H10L8 23H12L14 16H18L19 13H15Q15 12 18 12Z"
          fill="#2874ee"
        />
      </svg>
    </span>
  );
}
function Waves() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    const draw = () => {
      const w = el.clientWidth,
        h = el.clientHeight;
      const scale = Math.min(devicePixelRatio, 2);
      el.width = w * scale;
      el.height = h * scale;
      const ctx = el.getContext('2d')!;
      ctx.scale(scale, scale);
      for (const side of [0, 1]) {
        for (let row = 0; row < 44; row++) {
          const v = row / 43;
          for (let col = 0; col < w * 0.41; col += 7) {
            const u = col / (w * 0.41);
            const bend = Math.sin(6 * u - 1.35 * v + side * 0.72);
            const y =
              h *
              (0.5 +
                0.25 * u +
                (v - 0.5) * (0.33 + 0.13 * Math.cos(8 * u)) +
                0.125 * bend +
                0.045 * Math.sin(11 * u + v * 3 + side));
            ctx.fillStyle = `rgba(255,105,32,${(0.26 + 0.55 * Math.sin(v * Math.PI)) * (1 - u) ** 1.55})`;
            ctx.beginPath();
            ctx.arc(
              side ? w - col : col,
              y,
              (0.85 + Math.sin(v * Math.PI) * 0.68) * (1 - u * 0.6),
              0,
              Math.PI * 2,
            );
            ctx.fill();
          }
        }
      }
    };
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return <canvas className="waves" aria-hidden="true" ref={canvas} />;
}

export default function Landing() {
  const { user, theme, toggleTheme, loading } = useAuth();
  const router = useRouter();
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 600px)');
    const sync = () => setCompact(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [index, setIndex] = useState(0);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);
  const modal = useRef<HTMLDialogElement>(null);
  const sample = examples[index]!;
  function analyze(e: FormEvent) {
    e.preventDefault();
    let product;
    try {
      product = new URL(url.trim());
      if (
        !['https:', 'http:'].includes(product.protocol) ||
        product.username ||
        product.password ||
        product.port ||
        !(
          (/^(www\.|m\.)?amazon\.(in|com|co\.uk)$/i.test(product.hostname) &&
            /\/(dp|gp\/product)\/[a-z0-9]{10}(?:\/|$)/i.test(product.pathname)) ||
          (/^(www\.|m\.)?flipkart\.com$/i.test(product.hostname) &&
            product.pathname.includes('/p/'))
        )
      )
        throw new Error();
    } catch {
      setError('Paste a full Amazon or Flipkart product page URL, including https://.');
      return;
    }
    if (user) router.push(`/analyze?url=${encodeURIComponent(product.href)}`);
    else {
      sessionStorage.setItem('pt_pending_url', product.href);
      router.push('/login?continue=analyze');
    }
  }
  return (
    <div className="landing" id="analyzer">
      <header className="top">
        <div className="top-inner">
          <Link href="/" className="wordmark">
            <img src="/mark.svg" width="35" height="39" alt="" />
            <span>
              ProductTruth <b>AI</b>
            </span>
          </Link>
          <nav className={menu ? 'open' : ''} onClick={() => setMenu(false)}>
            <a href="#analyzer">Analyzer</a>
            <a href="#how">How it works</a>
            <a href="#features">Features</a>
            <a href="#faq">FAQ</a>
            {!user && (
              <Link className="mobile-only" href="/login">
                Log in
              </Link>
            )}
            <button className="mobile-only" onClick={toggleTheme}>
              Switch to {theme === 'dark' ? 'light' : 'dark'} mode
            </button>
          </nav>
          <div className="actions">
            <button onClick={toggleTheme} aria-label="Toggle theme">
              {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
            </button>
            {!user && !loading && <Link href="/login">Log in</Link>}
            <Link href={user ? '/dashboard' : '/signup'} className="cta">
              {user ? 'Dashboard' : 'Get started'} <ArrowRight size={16} />
            </Link>
            <button
              className="burger"
              aria-label="Toggle navigation"
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              {menu ? <X /> : <Menu />}
            </button>
          </div>
        </div>
      </header>
      <main>
        <div className="intro">
          <Waves />
          <section className="hero">
            <div className="eyebrow">
              <Sparkles size={15} fill="currentColor" /> AI-powered review analysis
            </div>
            <h1>
              See beyond the{' '}
              <span>
                stars.
                <svg viewBox="0 0 200 16" preserveAspectRatio="none" aria-hidden="true">
                  <path d="M2 14 Q72 -6 195 7 Q201 9 189 10 Q89 5 2 16Z" fill="currentColor" />
                </svg>
              </span>
            </h1>
            <p>
              Turn Amazon and Flipkart reviews into a clear Truth Score,
              <br className="desktop" /> real buyer insights, and red flags before you buy.
            </p>
            <form onSubmit={analyze}>
              <Link2 className="chain" size={23} />
              <input
                aria-invalid={!!error}
                aria-label="Product URL"
                placeholder={
                  compact ? 'Paste a product link' : 'Paste an Amazon or Flipkart product link'
                }
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setError('');
                }}
                maxLength={2048}
                type="text"
                inputMode="url"
              />
              {url && (
                <button
                  aria-label="Clear URL"
                  type="button"
                  onClick={() => {
                    setUrl('');
                    setError('');
                  }}
                >
                  <X size={18} />
                </button>
              )}
              <button disabled={loading} className="cta">
                Analyze <ArrowRight size={20} />
              </button>
            </form>
            {error && (
              <div className="url-error" role="alert">
                {error}
              </div>
            )}
            <div className="supported">
              Works with <Marketplace amazon /> <em /> <Marketplace />
            </div>
          </section>
        </div>
        <section className="preview" aria-label="Sample analyses">
          <div className="section-head">
            <h2>
              <ChartNoAxesCombined size={23} /> Sample analysis
            </h2>
            <div className="controls">
              <span>
                {index + 1} / {examples.length}
              </span>
              <button
                aria-label="Previous sample"
                onClick={() => setIndex((index + examples.length - 1) % examples.length)}
              >
                <ChevronLeft />
              </button>
              <button
                aria-label="Next sample"
                onClick={() => setIndex((index + 1) % examples.length)}
              >
                <ChevronRight />
              </button>
            </div>
          </div>
          <article className="example" aria-live="polite">
            <img className="product-photo" src={`/${sample.photo}.jpg`} alt={sample.name} />
            <div className="product">
              <div className="store-row">
                <Marketplace amazon={!index} />
                <span>•</span>
                {sample.reviews} sample reviews
              </div>
              <h3>{sample.name}</h3>
              <p>{sample.description}</p>
              <div className="rating">
                <b>{sample.rating}</b>
                {[0, 1, 2, 3, 4].map((i) => (
                  <Star
                    key={i}
                    size={17}
                    fill="currentColor"
                    style={i === 4 ? { clipPath: 'inset(0 40% 0 0)' } : {}}
                  />
                ))}
                <span>Marketplace rating</span>
              </div>
            </div>
            <div className="score">
              <div className="truth-gauge">
                <svg viewBox="0 0 110 110">
                  <circle
                    cx="55"
                    cy="55"
                    r="49"
                    fill="none"
                    stroke="var(--track)"
                    strokeWidth="9"
                  />
                  <circle
                    cx="55"
                    cy="55"
                    r="49"
                    pathLength="100"
                    strokeDasharray={`${sample.score} 100`}
                    strokeLinecap="round"
                    fill="none"
                    stroke="#0ab681"
                    strokeWidth="9"
                    transform="rotate(-90 55 55)"
                  />
                </svg>
                <b>{sample.score}</b>
                <small>/100</small>
              </div>
              <div>
                <h4>Truth Score</h4>
                <span className="verdict">
                  <ShieldCheck size={15} /> Very good
                </span>
                <button onClick={() => modal.current?.showModal()}>
                  View full report <ArrowRight size={16} />
                </button>
              </div>
            </div>
          </article>
          <dialog
            ref={modal}
            aria-label="Sample report"
            onClick={(e) => {
              if (e.target === modal.current) modal.current.close();
            }}
          >
            <div className="detail">
              <button className="print" aria-label="Print report" onClick={() => window.print()}>
                <Printer size={19} />
              </button>
              <button
                className="close"
                aria-label="Close report"
                onClick={() => modal.current?.close()}
              >
                <X />
              </button>
              <small>Illustrative sample · {sample.reviews} synthetic reviews</small>
              <h2>{sample.name}</h2>
              <strong>Truth Score: {sample.score}/100</strong>
              <p>{sample.summary}</p>
              <div className="signals">
                <span>
                  <CheckCircle2 />
                  {sample.high}
                </span>
                <span>
                  <TriangleAlert />
                  {sample.low}
                </span>
              </div>
              {sample.aspects.map(([name, value]) => (
                <div className="aspect" key={name}>
                  {name}
                  <b>{value}</b>
                  <progress value={value} max="100" />
                </div>
              ))}
              <Link href={user ? '/analyze' : '/signup'} className="cta">
                Try the analyzer <ArrowRight size={17} />
              </Link>
            </div>
          </dialog>
        </section>
        <section className="explain" id="how">
          <h2>How it works</h2>
          <p>
            Paste a product link, choose a review sample or live collection, and inspect the
            results. AI classifies the feedback. A transparent formula calculates your Truth Score.
          </p>
          <div className="weights">
            {weights.map(([title, n, desc]) => (
              <div key={title}>
                <b>{n}%</b>
                <h3>{title}</h3>
                <p>{desc}</p>
              </div>
            ))}
          </div>
        </section>
        <section className="explain" id="features">
          <h2>Explore the evidence</h2>
          <div className="features">
            {[
              [
                ShieldCheck,
                'Review signals',
                'Spot duplicate reviews, unusual bursts and mismatches between text and ratings.',
                '/analyze',
              ],
              [
                Scale,
                'Product comparison',
                'Compare scores, recurring complaints and buyer confidence side by side.',
                '/compare',
              ],
              [
                Database,
                'Data Lab',
                'Explore sample datasets or collect and export review evidence.',
                '/data-lab',
              ],
            ].map(([Icon, title, desc, path]) => {
              const I = Icon as typeof Scale;
              return (
                <Link key={String(title)} href={String(path)}>
                  <I />
                  <h3>
                    {String(title)} <ArrowRight size={17} />
                  </h3>
                  <p>{String(desc)}</p>
                </Link>
              );
            })}
          </div>
        </section>
        <section className="explain" id="faq">
          <h2>Frequently asked questions</h2>
          {faq.map(([q, a]) => (
            <details key={q}>
              <summary>
                {q}
                <ChevronDown size={18} />
              </summary>
              <p>{a}</p>
            </details>
          ))}
        </section>
      </main>
      <footer>
        ProductTruth AI <a href="#analyzer">Back to analyzer ↑</a>
      </footer>
    </div>
  );
}
