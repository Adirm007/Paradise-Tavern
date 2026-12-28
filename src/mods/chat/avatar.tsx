import { type CSSProperties } from 'react';
import { Portrait, usePortrait } from '../../ui/parts/art';
import { desk } from '../../ui/store/desk';

/** Stable illustrations for contacts with no image on the card or in the player's library. */
function Scene({ seed }: { seed: number }) {
  const warm = !!(seed & 32);
  switch (seed % 8) {
    case 1: return <>
      <path fill={warm ? '#eebea2' : '#adbfee'} d="M0 0H80V80H0Z"/>
      <g transform="rotate(-8 40 40)">
        <path fill="#fff6e9" d="M6 80Q4 50 14 35L15 11Q17 6 34 25Q42 22 52 26Q70 6 70 16L68 40Q77 57 74 80Z"/>
        <path fill="#4c4151" d="M14 35L15 11Q17 6 34 25Q28 39 11 43ZM45 25L52 26Q70 6 70 16L68 40L69 44Q51 39 45 25"/>
        <g fill="#312943"><ellipse cx="27" cy="45" rx="2.8" ry="4.2"/><ellipse cx="54" cy="45" rx="2.8" ry="4.2"/></g>
        <path fill="#b16c67" d="M36 49Q40 47 45 49L41 54Z"/>
        <path fill="none" stroke="#413749" strokeWidth="1.7" strokeLinecap="round" d="M32 54Q36 60 41 54Q45 60 50 54M19 51L6 49M20 55L7 57M60 51L74 49M60 55L75 58"/>
        <path stroke="#d9644e" strokeWidth="6" fill="none" d="M12 65Q41 76 71 66"/><circle fill="#ffcc61" cx="42" cy="72" r="6"/>
      </g>
    </>;
    case 2: return <>
      <path fill="#f9dfdc" d="M0 0H80V80H0Z"/><path fill="none" stroke="#5473a7" strokeWidth="3" d="M26 80Q37 63 36 25M31 68L56 45"/>
      <path fill="#5979a9" d="M32 74Q5 70 7 50Q27 48 32 74M38 80Q48 57 73 59Q68 78 38 80"/>
      <g transform="translate(33 31) rotate(10)">{Array.from({ length: 7 }, (_, i) => <ellipse key={i} transform={`rotate(${i * 360 / 7})`} fill="#fffdf4" cy="-14" ry="13" rx="8.5"/>)}<circle fill="#eea337" r="9"/></g>
      <circle fill="#ce6f80" cx="60" cy="40" r="9"/>
    </>;
    case 3: case 4: return <>
      <path fill={warm ? '#87b1e5' : '#eda492'} d="M0 0H80V80H0Z"/><circle fill="#ffefc9" cx="54" cy="30" r="17"/>
      <path fill="#6575a0" d="M0 30L13 34 26 40 46 42 80 36V80H0Z"/>
      <path fill="#34578a" d="M0 43L80 42V80H0Z"/>
      <path fill="#85b9cd" d="M0 51H80V55H0ZM9 62L74 59 75 62 22 65Z"/>
      <path fill="#ffe9cf" d="M31 18V50H12ZM34 24L46 50H34ZM43 46H69L54 48ZM50 52H63L54 54Z"/>
      <path fill="#202d52" d="M11 52H49L42 59H17Z"/>
    </>;
    default: return <>
      <path fill={warm ? '#e2ae85' : '#8c9cd5'} d="M0 0H80V80H0Z"/><circle fill="#fff3db" cx="26" cy="22" r="12"/>
      <path fill="#727ba0" d="M0 44L16 31 30 38 48 15 58 23 80 45V80H0Z"/>
      <path fill="#f6f3f2" d="M29 39L48 15 58 23 66 32 54 26 49 30 46 25 40 34 38 31Z"/>
      <path fill="#364b76" d="M0 48L21 43 36 51 68 35 80 41V80H0Z"/>
      <path fill="#1d2e51" d="M0 51L15 57 12 48 18 51 15 43 19 45 21 36 26 47 23 46 29 54 25 52 31 61 40 65 80 51V80H0Z"/>
    </>;
  }
}
export function Avatar({ name, size }: { name: string; size: number }) {
  const url = usePortrait(name);
  const seed = [...name].reduce((h, c) => (h * 31 + c.codePointAt(0)!) >>> 0, 0);
  if (!url && [0, 5, 6].includes(seed % 8)) return <Portrait name={name} size={size} className="pt-chat-face"/>;
  return <span className="pt-portrait avatar pt-chat-face" aria-hidden="true" style={{ '--pt-portrait': size + 'px' } as CSSProperties}>
    {url ? <img src={url} draggable={false} alt="" onError={() => desk.art.lose(url)}/> : <svg width="100%" height="100%" viewBox="0 0 80 80"><Scene seed={seed}/></svg>}
  </span>;
}
