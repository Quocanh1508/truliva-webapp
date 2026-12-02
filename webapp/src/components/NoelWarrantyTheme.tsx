import { Snowflake } from 'lucide-react';
import knitBase from '../assets/noel-knit-base.webp';
import knitScene from '../assets/noel-knit-scene.webp';

// Hết ngày 25/12/2026 (giờ VN) tự động tắt giao diện Giáng sinh và về giao diện gốc
export const IS_NOEL_WARRANTY = Date.now() < Date.parse('2026-12-26T00:00:00+07:00');

// Rải đều ngang màn hình, lệch pha nhau; mỗi bông rơi 24–40 giây
const FLAKES = Array.from({ length: 22 }, (_, i) => ({
  left: `${(i * 37 + 4) % 100}%`,
  size: 10 + ((i * 5) % 9),
  opacity: 0.35 + ((i * 3) % 5) * 0.1,
  animationDuration: `${24 + ((i * 7) % 17)}s`,
  animationDelay: `${-i * 4.3}s`,
}));

/** Nền len đỏ, viền họa tiết Giáng sinh và tuyết rơi cho trang /warranty-activate (phần tử cha có class `noel-warranty`). */
export default function NoelWarrantyTheme() {
  return (
    <>
      <style>{`
        .noel-warranty {
          background: url(${knitBase}) center top / 168px auto repeat, #5E0A17;
        }
        .noel-warranty-band {
          position: absolute;
          left: 0;
          right: 0;
          pointer-events: none;
          background: url(${knitScene}) center bottom / 336px auto repeat-x;
        }
        .noel-warranty-band-top { top: 56px; height: 29.333px; opacity: 0.9; }
        .noel-warranty-band-bottom { bottom: 0; height: 110px; opacity: 0.85; }
        @media (min-width: 768px) {
          .noel-warranty { background-size: 252px auto, auto; }
          .noel-warranty-band { background-size: 504px auto; }
          .noel-warranty-band-top { top: 62px; height: 44px; }
          .noel-warranty-band-bottom { height: 165px; }
        }

        @keyframes noelWarrantySnow {
          from { transform: translate3d(0, -20px, 0); }
          33% { transform: translate3d(14px, 33%, 0); }
          66% { transform: translate3d(-8px, 66%, 0); }
          to { transform: translate3d(8px, 100%, 0); }
        }
        .noel-warranty-snow {
          position: absolute;
          top: 0;
          bottom: 0;
          color: #FFFFFF;
          animation: noelWarrantySnow 30s linear infinite;
          will-change: transform;
        }
        @media (prefers-reduced-motion: reduce) {
          .noel-warranty-snow { display: none; }
        }

        /* Thẻ chính: miếng vải len đỏ đô khâu chỉ kem đồng bộ trang đăng nhập */
        .noel-warranty-card {
          background: #3E0610;
          border: 2px dashed rgba(248, 239, 222, 0.6);
          outline: 6px solid #3E0610;
          box-shadow: 0 24px 50px 4px rgba(20, 0, 5, 0.55);
        }
        .noel-warranty-header {
          background: rgba(62, 6, 16, 0.95);
          border-color: rgba(248, 239, 222, 0.2);
          box-shadow: 0 6px 20px rgba(20, 0, 5, 0.35);
        }
        .noel-warranty-footer {
          background: rgba(43, 4, 11, 0.94);
          border-color: rgba(248, 239, 222, 0.16);
          color: #E6CFC0;
        }
      `}</style>

      <div aria-hidden="true" className="absolute inset-0 pointer-events-none z-0 overflow-hidden">
        <div className="noel-warranty-band noel-warranty-band-top" />
        <div className="noel-warranty-band noel-warranty-band-bottom" />
        {FLAKES.map(({ left, size, opacity, ...timing }) => (
          <div key={left} className="noel-warranty-snow" style={{ left, opacity, ...timing }}>
            <Snowflake size={size} />
          </div>
        ))}
      </div>
    </>
  );
}
