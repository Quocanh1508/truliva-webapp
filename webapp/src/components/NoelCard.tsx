import type { CSSProperties } from 'react';

const PALETTE: Record<string, string> = {
  W: '#FFFFFF', w: '#CFE0F2', G: '#2F9E62', g: '#1C6E44', Y: '#FFCB45', R: '#DB2B42', r: '#A5182C',
  B: '#8A5533', b: '#5C361E', L: '#8AD3FA', l: '#3E9FE3', K: '#14264A', P: '#F7A1A8', O: '#F58634', C: '#FFE39A',
};

const TREE = [
  '........Y........',
  '.......YYY.......',
  '........Y........',
  '........G........',
  '.......GGG.......',
  '......GGRGG......',
  '.....WWGGGWW.....',
  '.......GGg.......',
  '......GGGGg......',
  '.....GYGGGGg.....',
  '....GGGGGGRGg....',
  '...WWWGGGGGWWW...',
  '.....GGGGGGg.....',
  '....GGRGGGYGg....',
  '...GGGGGGGGGGg...',
  '..GGGYGGGGRGGGg..',
  '.WWWWGGGGGGGWWWW.',
  '.......BBb.......',
  '.......BBb.......',
];

// Giọt nước Truliva đội mũ Noel
const DROP = [
  '..........WW.',
  '......RRR.WW.',
  '....RRRRRRr..',
  '...RRRRRRr...',
  '..WWWWWWWWW..',
  '..WWWWWWWWw..',
  '..LLLLLLLLL..',
  '.LWLLLLLLLLL.',
  '.LWLKLLLKLLL.',
  'LWLLKLLLKLLLl',
  'LLLPLLLLLPLLl',
  'LLLLKLLLKLLll',
  '.LLLLKKKLLLl.',
  '.lLLLLLLLlll.',
  '..lllllllll..',
];

const SNOWMAN = [
  '....KKKKK....',
  '....KKKKK....',
  '....RRRRR....',
  '..KKKKKKKKK..',
  '....WWWWW....',
  '...WKWWKWW...',
  '...WWWOOOW...',
  '...WWWWWWW...',
  '...RRRRRRr...',
  '..WWWWRRWWW..',
  '.WWWWKRRWWWw.',
  '.WWWWWWWWWWw.',
  '.WWWWKWWWWww.',
  '.WWWWWWWWWww.',
  '..wwwwwwwww..',
];

const HOUSE = [
  '...............WWWWW...',
  '...........W...RRRRr...',
  '.........WWWWW.RRRRr...',
  '.......WWWWWWWWWRRr....',
  '.....WWWWrrrrrWWWWr....',
  '...WWWWrrrrrrrrrWWWW...',
  '.WWWWrrrrrrrrrrrrrWWWW.',
  '.WW.BBBBBBBBBBBBBBB.WW.',
  '....BBBBBBBBBBBBBBB....',
  '....BCCbCCBBBggggBB....',
  '....BCCbCCBBBgRRgBB....',
  '....BbbbbbBBBgRRgBB....',
  '....BCCbCCBBBggggBB....',
  '....BCCbCCBBBgggYBB....',
  '....BWWWWWBBBggggBB....',
];

const GIFT = [
  '..YY.YY..',
  '...YYY...',
  'RRRRYRRRR',
  'rrrrYrrrr',
  'RRRRYRRRr',
  'RRRRYRRRr',
  'RRRRYRRRr',
];

const W = 112;
const H = 46;

/** Vẽ sprite, gộp các ô liền nhau cùng màu thành một rect. */
function Sprite({ rows, x, y }: { rows: string[]; x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      {rows.flatMap((row, ry) =>
        [...row.matchAll(/([^.])\1*/g)].map((m) => (
          <rect key={`${ry}-${m.index}`} x={m.index} y={ry} width={m[0].length} height={1} fill={PALETTE[m[1]]} />
        ))
      )}
    </g>
  );
}

const hill = (base: number, amp: number, freq: number, phase: number) =>
  Array.from({ length: W }, (_, x) => {
    const top = Math.round(base + amp * Math.sin(x * freq + phase));
    return `M${x} ${top}h1V${H}h-1z`;
  }).join('');

const FAR_HILL = hill(31, 3, 0.07, 1);
const NEAR_HILL = hill(40, 1.4, 0.09, 4);

// Trăng tròn bán kính 5 ô, tâm (56, 9)
const MOON = Array.from({ length: 11 }, (_, i) => {
  const half = Math.round(Math.sqrt(30 - (i - 5) ** 2));
  return `M${56 - half} ${4 + i}h${half * 2 + 1}v1h-${half * 2 + 1}z`;
}).join('');

const STARS = [[5, 5], [14, 11], [24, 4], [37, 8], [44, 3], [68, 5], [77, 11], [86, 3], [97, 8], [107, 4], [33, 15], [72, 17]];
const FLAKES = Array.from({ length: 26 }, (_, i) => ({
  x: (i * 43 + 7) % W,
  style: { animationDuration: `${9 + ((i * 5) % 7)}s`, animationDelay: `${-i * 1.7}s` } as CSSProperties,
}));

/** Thiệp Giáng sinh trong mục Thông báo. Dòng đầu của `content` là lời chào theo vai trò. */
export default function NoelCard({ content, isRead, createdAt }: { content: string; isRead: boolean; createdAt: string }) {
  const [greeting, wish, ...rest] = content.split('\n');
  return (
    <div className="rounded-xl overflow-hidden border-2 border-[#1B3A6B] bg-[#FFFBF2] shadow-md">
      <style>{`
        @keyframes noelCardFall { from { transform: translateY(-2px); } to { transform: translateY(${H}px); } }
        @keyframes noelCardTwinkle { 50% { opacity: .25; } }
        .noel-card-flake { animation: noelCardFall 10s linear infinite; }
        .noel-card-star { animation: noelCardTwinkle 3s steps(2) infinite; }
        @media (prefers-reduced-motion: reduce) {
          .noel-card-flake { display: none; }
          .noel-card-star { animation: none; }
        }
      `}</style>
      <svg viewBox={`0 0 ${W} ${H}`} shapeRendering="crispEdges" className="block w-full" role="img" aria-label="Cảnh đêm Giáng sinh: ngôi nhà phủ tuyết, cây thông, người tuyết và giọt nước Truliva đội mũ Noel">
        <rect width={W} height={15} fill="#14264A" />
        <rect y={14} width={W} height={12} fill="#1B3A6B" />
        <rect y={26} width={W} height={17} fill="#2A518E" />
        {STARS.map(([x, y], i) => (
          <rect key={x} x={x} y={y} width={1} height={1} fill="#FFE39A" className="noel-card-star" style={{ animationDelay: `${i * 0.4}s` }} />
        ))}
        <path d={MOON} fill="#FFF3CF" />
        <path d="M53 7h2v2h-2zM58 10h2v1h-2zM55 12h1v1h-1z" fill="#F0D894" />
        <path d={FAR_HILL} fill="#9DBBE0" />
        <Sprite rows={HOUSE} x={4} y={26} />
        <path d={NEAR_HILL} fill="#FFFFFF" />
        <Sprite rows={TREE} x={30} y={23} />
        <Sprite rows={DROP} x={51} y={27} />
        <Sprite rows={GIFT} x={67} y={36} />
        <Sprite rows={SNOWMAN} x={83} y={27} />
        {FLAKES.map((f, i) => (
          <rect key={i} x={f.x} y={0} width={1} height={1} fill="#FFFFFF" className="noel-card-flake" style={f.style} />
        ))}
      </svg>

      <div className="px-5 py-6 sm:px-8 text-center text-[#1F2A3D]">
        <p className="text-[15px] font-semibold text-[#A5182C]">
          {greeting}
          {!isRead && <span className="ml-2 inline-block w-2 h-2 rounded-full bg-[#DB2B42] align-middle" title="Chưa đọc" />}
        </p>
        <p className="mt-3 text-xl sm:text-2xl font-bold leading-snug text-[#1B3A6B] text-balance">{wish}</p>
        <p className="mt-3 text-base leading-relaxed text-pretty">{rest.join(' ')}</p>
        <p className="mt-5 text-sm">Thân mến,</p>
        <p className="text-lg font-bold text-[#1B3A6B]">Truliva</p>
        <p className="mt-4 text-xs text-gray-500">{new Date(createdAt).toLocaleString('vi-VN')}</p>
      </div>
    </div>
  );
}
