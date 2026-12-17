import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { LogIn, ShieldCheck, AlertTriangle, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { fetchApi } from '../api/client';
import { isSandboxEnvironment } from '../components/SandboxBanner';
import NoelLoginTheme from '../components/NoelLoginTheme';
import logoTheu from '../assets/noel-logo-theu.webp';

// Hết ngày 25/12/2026 (giờ VN) tự về giao diện cũ
const IS_NOEL = Date.now() < Date.parse('2026-12-26T00:00:00+07:00');

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  baseAlpha: number;
}

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  
  const { user, loading: authLoading, login } = useAuth();
  const navigate = useNavigate();

  // Redirect if user is already logged in
  useEffect(() => {
    if (!authLoading && user) {
      if (user.role === 'DEV') {
        navigate('/dev/feedbacks', { replace: true });
      } else if (user.role === 'KTV') {
        navigate('/ktv/my-orders', { replace: true });
      } else {
        navigate('/admin/orders', { replace: true });
      }
    }
  }, [user, authLoading, navigate]);

  // Canvas Constellation Reference
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mouseRef = useRef<{ x: number | null; y: number | null }>({ x: null, y: null });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationFrameId: number;
    let particles: Particle[] = [];
    const isMobile = window.innerWidth < 768;
    const maxParticles = isMobile ? 18 : 50; // Optimized particle count for smooth mobile rendering
    const connectionDist = isMobile ? 80 : 110;
    const mouseConnectionDist = 130;

    let lastWidth = window.innerWidth;
    let lastHeight = window.innerHeight;

    const resizeCanvas = () => {
      // Avoid canvas reset on mobile keyboard popups where width doesn't change
      if (Math.abs(window.innerWidth - lastWidth) < 10 && Math.abs(window.innerHeight - lastHeight) < 80 && isMobile) {
        return;
      }
      lastWidth = window.innerWidth;
      lastHeight = window.innerHeight;
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    // Initialize particles
    particles = [];
    for (let i = 0; i < maxParticles; i++) {
      particles.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        vx: (Math.random() - 0.5) * 0.3,
        vy: (Math.random() - 0.5) * 0.3,
        radius: Math.random() * 1.8 + 1,
        alpha: Math.random() * 0.3 + 0.15,
        baseAlpha: Math.random() * 0.2 + 0.1,
      });
    }

    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const mouse = mouseRef.current;

      // Draw connections
      for (let i = 0; i < particles.length; i++) {
        const p1 = particles[i];
        
        // Connect to other particles
        for (let j = i + 1; j < particles.length; j++) {
          const p2 = particles[j];
          const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
          if (dist < connectionDist) {
            const alpha = (1 - dist / connectionDist) * 0.12;
            ctx.beginPath();
            ctx.strokeStyle = `rgba(59, 130, 246, ${alpha})`;
            ctx.lineWidth = 0.7;
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
          }
        }

        // Connect to mouse or touch point
        if (mouse.x !== null && mouse.y !== null) {
          const distToMouse = Math.hypot(p1.x - mouse.x, p1.y - mouse.y);
          if (distToMouse < mouseConnectionDist) {
            const alpha = (1 - distToMouse / mouseConnectionDist) * 0.4;
            
            ctx.beginPath();
            ctx.strokeStyle = `rgba(6, 182, 212, ${alpha})`;
            ctx.lineWidth = 1;
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(mouse.x, mouse.y);
            ctx.stroke();

            p1.alpha = p1.baseAlpha + (1 - distToMouse / mouseConnectionDist) * 0.5;
          } else {
            p1.alpha = p1.baseAlpha;
          }
        } else {
          p1.alpha = p1.baseAlpha;
        }

        // Update particle position
        p1.x += p1.vx;
        p1.y += p1.vy;

        // Wrap boundaries
        if (p1.x < 0) p1.x = canvas.width;
        if (p1.x > canvas.width) p1.x = 0;
        if (p1.y < 0) p1.y = canvas.height;
        if (p1.y > canvas.height) p1.y = 0;

        // Draw particle
        ctx.beginPath();
        ctx.arc(p1.x, p1.y, p1.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(14, 165, 233, ${p1.alpha})`;
        ctx.fill();
      }

      animationFrameId = requestAnimationFrame(draw);
    };

    draw();

    return () => {
      window.removeEventListener('resize', resizeCanvas);
      cancelAnimationFrame(animationFrameId);
    };
  }, []);

  const handleMouseMove = (e: React.MouseEvent) => {
    mouseRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleMouseLeave = () => {
    mouseRef.current = { x: null, y: null };
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length > 0) {
      mouseRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length > 0) {
      mouseRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  };

  const handleTouchEnd = () => {
    mouseRef.current = { x: null, y: null };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const data = await fetchApi('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      
      if (data.token) {
        localStorage.setItem('session_token', data.token);
      }
      
      login(data.user);
      
      if (data.user.role === 'DEV') {
        navigate('/dev/feedbacks');
      } else if (data.user.role === 'KTV') {
        navigate('/ktv/my-orders');
      } else {
        navigate('/admin/orders');
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div 
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className={`relative flex items-center justify-center min-h-screen h-[100dvh] w-full overflow-hidden cyber-bg ${IS_NOEL ? 'noel-login' : ''}`}
      style={{ WebkitTapHighlightColor: 'transparent' }}
    >
      {IS_NOEL ? <NoelLoginTheme /> : (
        <>
          {/* Subtle grid pattern overlay */}
          <div className="absolute inset-0 pointer-events-none z-0 cyber-grid" />

          {/* Interactive Canvas Particle Network */}
          <canvas 
            ref={canvasRef} 
            className="absolute inset-0 pointer-events-none z-10" 
            style={{ transform: 'translateZ(0)', willChange: 'transform' }}
          />

          {/* Ambient Glowing Orbs */}
          <div className="cyber-orb orb-blue z-0" />
          <div className="cyber-orb orb-cyan z-0" />
        </>
      )}

      <style>{`
        .cyber-bg {
          background: radial-gradient(circle at 50% 30%, #0B132B 0%, #050A16 70%, #010204 100%);
        }

        .cyber-grid {
          background-image: 
            linear-gradient(rgba(59, 130, 246, 0.03) 1px, transparent 1px),
            linear-gradient(90deg, rgba(59, 130, 246, 0.03) 1px, transparent 1px);
          background-size: 32px 32px;
          background-position: center;
        }

        .cyber-orb {
          position: absolute;
          border-radius: 50%;
          filter: blur(120px);
          -webkit-filter: blur(120px);
          pointer-events: none;
          opacity: 0.3;
          mix-blend-mode: screen;
          transform: translateZ(0);
        }

        .orb-blue {
          width: 500px;
          height: 500px;
          background: radial-gradient(circle, rgba(37, 99, 235, 0.22) 0%, rgba(37, 99, 235, 0) 70%);
          top: -10%;
          left: 15%;
          animation: float-slow 15s infinite alternate;
        }

        .orb-cyan {
          width: 550px;
          height: 550px;
          background: radial-gradient(circle, rgba(6, 182, 212, 0.18) 0%, rgba(6, 182, 212, 0) 70%);
          bottom: -10%;
          right: 15%;
          animation: float-slow 20s infinite alternate-reverse;
        }

        @keyframes float-slow {
          0% { transform: translate(0, 0) scale(1); }
          100% { transform: translate(30px, 20px) scale(1.05); }
        }

        /* 3D Glassmorphism Card Style - Fixed WebKit Composite Glitch */
        .glow-card {
          position: relative;
          background: rgba(10, 18, 36, 0.88);
          -webkit-backdrop-filter: blur(20px);
          backdrop-filter: blur(20px);
          border-radius: 1.25rem;
          padding: 2.5rem 2.25rem;
          width: 100%;
          max-width: 410px;
          margin: 1.5rem;
          border: 1px solid rgba(59, 130, 246, 0.3);
          box-shadow: 
            0 20px 45px -10px rgba(0, 0, 0, 0.6), 
            0 10px 20px -10px rgba(0, 0, 0, 0.4),
            0 0 35px rgba(59, 130, 246, 0.08);
          transform: translateZ(0);
          will-change: transform;
        }

        .cyber-label {
          color: #94a3b8;
          font-size: 13px;
          font-weight: 500;
          margin-bottom: 6px;
          display: block;
        }

        .cyber-input {
          background: rgba(5, 10, 20, 0.5);
          border: 1px solid rgba(255, 255, 255, 0.08);
          color: white;
          width: 100%;
          padding: 0.75rem 1rem;
          border-radius: 0.75rem;
          font-size: 14px;
          transition: all 0.25s ease;
        }

        .cyber-input:focus {
          border-color: rgba(59, 130, 246, 0.7);
          box-shadow: 0 0 12px rgba(59, 130, 246, 0.25);
          background: rgba(5, 10, 20, 0.7);
          outline: none;
        }

        .cyber-input::placeholder {
          color: #475569;
        }

        .cyber-btn {
          background: linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%);
          border: none;
          color: white;
          font-weight: 600;
          font-size: 14px;
          padding: 0.85rem;
          border-radius: 0.75rem;
          box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);
          transition: all 0.25s ease;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 0.5rem;
          cursor: pointer;
        }

        .cyber-btn:hover:not(:disabled) {
          background: linear-gradient(135deg, #3B82F6 0%, #2563EB 100%);
          box-shadow: 0 6px 16px rgba(59, 130, 246, 0.4);
          transform: translateY(-1px);
        }

        .cyber-btn:active:not(:disabled) {
          transform: translateY(1px);
          box-shadow: 0 2px 6px rgba(37, 99, 235, 0.2);
        }

        .cyber-btn:disabled {
          opacity: 0.5;
          cursor: not-allowed;
          box-shadow: none;
        }

        .cyber-alert {
          background: rgba(239, 68, 68, 0.1);
          border: 1px solid rgba(239, 68, 68, 0.2);
          color: #F87171;
          padding: 0.75rem;
          border-radius: 0.75rem;
          font-size: 13px;
          margin-bottom: 1.25rem;
          text-align: center;
        }
      `}</style>

      {/* Login Card (Stationary) */}
      <div className="glow-card relative z-20 transition-all duration-300 group">
        <div className="text-center mb-6">
          {/* Logo - Enlarged Container */}
          <div className="flex justify-center mb-5 relative">
            {IS_NOEL ? (
              <img src={logoTheu} alt="Truliva Logo" width={600} height={190} className="w-[270px] h-auto" />
            ) : (
              <>
                <div className="bg-white rounded-3xl p-2.5 shadow-[0_12px_40px_rgba(37,99,235,0.25)] border border-white/20 flex items-center justify-center h-28 w-28 overflow-hidden transition-all duration-300 group-hover:scale-[1.05]">
                  <img 
                    src="/logo.png?v=2" 
                    alt="Truliva Logo" 
                    className="h-[145%] w-[145%] object-contain"
                  />
                </div>
                {/* Ambient logo glow */}
                <div className="absolute inset-0 bg-blue-500/15 blur-3xl rounded-full pointer-events-none z-[-1]" />
              </>
            )}
          </div>
          {isSandboxEnvironment() ? (
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-[13px] font-bold tracking-wide uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-[0_0_20px_rgba(245,158,11,0.25)] select-none animate-pulse">
              <AlertTriangle size={14} className="text-amber-400" />
              <span>SANDBOX • CỔNG TEST 8443</span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-[13px] font-bold tracking-wide uppercase bg-blue-500/10 text-blue-400 border border-blue-500/20 select-none">
              <ShieldCheck size={14} className="text-blue-400 animate-pulse" />
              <span>Truliva App</span>
            </div>
          )}
          <h2 className="font-bold text-[18px] mt-3.5 text-white tracking-wide leading-snug">
            Hệ thống quản lý dịch vụ<br />và kỹ thuật viên
          </h2>
        </div>

        {error && <div className="cyber-alert">{error}</div>}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="form-group">
            <label className="cyber-label">Tài khoản</label>
            <input
              type="text"
              className="cyber-input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Nhập tên đăng nhập"
              required
            />
          </div>

          <div className="form-group">
            <div className="flex justify-between items-center mb-1">
              <label className="cyber-label mb-0">Mật khẩu</label>
              <Link to="/forgot-password" style={{ color: IS_NOEL ? '#F7DFB0' : '#60A5FA' }} className="text-xs font-semibold hover:underline transition-colors">
                Quên mật khẩu?
              </Link>
            </div>
            <div className="relative flex items-center">
              <input
                type={showPassword ? 'text' : 'password'}
                className="cyber-input pr-11"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Nhập mật khẩu"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 text-slate-400 hover:text-white p-1 rounded-md transition-colors cursor-pointer focus:outline-none flex items-center justify-center select-none"
                title={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                tabIndex={-1}
              >
                {showPassword ? <EyeOff size={18} className="text-blue-400" /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            className="cyber-btn w-full mt-2"
            disabled={loading || !username || !password}
          >
            {loading ? <span className="spinner border-2 border-white/30 border-t-white rounded-full w-5 h-5 animate-spin"></span> : <><LogIn size={18} /> Đăng nhập</>}
          </button>
        </form>

      </div>

    </div>
  );
}
