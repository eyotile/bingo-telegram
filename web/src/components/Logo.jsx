import { useId } from 'react';

/**
 * Animated "Home" mark: a gradient tile with a house whose outline draws in,
 * a bingo ball bouncing inside it, and a light sweep. Motion stops for prefers-reduced-motion.
 */
export default function Logo({ size = 38, animated = true }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg className={`logo ${animated ? 'logo-animated' : ''}`} width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="Home">
      <defs>
        <linearGradient id={`t${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff8a2a" />
          <stop offset=".55" stopColor="#f02a1c" />
          <stop offset="1" stopColor="#b80d14" />
        </linearGradient>
        <radialGradient id={`b${id}`} cx=".35" cy=".3" r=".75">
          <stop offset="0" stopColor="#fff3b0" />
          <stop offset=".35" stopColor="#ffd23f" />
          <stop offset="1" stopColor="#ff9a1c" />
        </radialGradient>
        <linearGradient id={`s${id}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset=".5" stopColor="#fff" stopOpacity=".45" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <clipPath id={`c${id}`}><rect width="64" height="64" rx="18" /></clipPath>
      </defs>
      <g clipPath={`url(#c${id})`}>
        <rect width="64" height="64" fill={`url(#t${id})`} />
        <rect width="64" height="32" fill="#fff" opacity=".08" />
        <rect className="logo-sweep" x="-40" y="-10" width="24" height="84" fill={`url(#s${id})`} transform="rotate(20 32 32)" />
      </g>
      <g fill="none" stroke="#fff" strokeWidth="4.6" strokeLinecap="round" strokeLinejoin="round">
        <path className="logo-roof" d="M12 31 32 14l20 17" pathLength="1" />
        <path className="logo-walls" d="M18 27v19a4 4 0 0 0 4 4h20a4 4 0 0 0 4-4V27" pathLength="1" />
        <path d="M42 17v5" />
      </g>
      <ellipse className="logo-shadow" cx="32" cy="47" rx="6.5" ry="1.7" fill="#5a0508" opacity=".4" />
      <g className="logo-ball">
        <circle cx="32" cy="37" r="8.2" fill={`url(#b${id})`} />
        <circle cx="32" cy="37" r="4.4" fill="#fff" />
        <text x="32" y="39.3" textAnchor="middle" fontSize="6.4" fontWeight="800" fill="#7a1a00" fontFamily="Unbounded, sans-serif">B</text>
      </g>
    </svg>
  );
}
