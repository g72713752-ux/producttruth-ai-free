export function Brand() {
  return (
    <svg width="31" height="31" viewBox="0 0 32 32" fill="currentColor" aria-hidden>
      <path d="M8 3h24l-4.6 7h-24zM5 13h22l-4.6 7H.4zM5 23h21l-4.4 7H.6z" />
    </svg>
  );
}
export function Star({ size = 62 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-34 -34 68 68" aria-hidden>
      {Array.from({ length: 20 }, (_, i) => (
        <path
          key={i}
          d="M-1.5 -8 L-2.45 -30 Q0 -33 2.45 -30 L1.5 -8Z"
          transform={`rotate(${i * 18})`}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}
export function Waves() {
  return (
    <svg className="waves" viewBox="0 0 1200 240" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="fadeDots">
          <stop stopColor="#ff7824" stopOpacity=".82" />
          <stop offset=".43" stopColor="#ff8838" stopOpacity=".48" />
          <stop offset="1" stopColor="#ff994a" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0, 1].map((side) => (
        <g
          key={side}
          transform={side ? 'translate(1200 0) scale(-1 1)' : ''}
          stroke="url(#fadeDots)"
          fill="none"
          strokeLinecap="round"
          strokeDasharray="0.1 5.5"
          strokeWidth="1.85"
        >
          {Array.from({ length: 34 }, (_, i) => {
            const v = i / 33;
            return (
              <path
                key={i}
                d={
                  side
                    ? `M-3 ${30 + v * 125} C132 ${40 + v * 192} 245 ${252 - v * 270} 550 ${90 + v * 60}`
                    : `M-3 ${78 + v * 114} C136 ${194 - v * 186} 225 ${-60 + v * 314} 549 ${96 + v * 35}`
                }
              />
            );
          })}
        </g>
      ))}
    </svg>
  );
}
export function SourceLogo({ id }: { id: string }) {
  return id === 'amazon' ? (
    <span className="az" aria-label="Amazon">
      a
      <svg viewBox="0 0 20 7">
        <path d="M1 1q8 6 17 0l-1 3" stroke="#ff9900" strokeWidth="1.8" fill="none" />
      </svg>
    </span>
  ) : (
    <span className="fk" aria-label="Flipkart">
      <b>f</b>
    </span>
  );
}
