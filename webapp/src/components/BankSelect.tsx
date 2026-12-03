import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Check, Search, Building2, PencilLine } from 'lucide-react';

export interface BankOption {
  code: string;
  name: string;
  fullName: string;
  logoUrl: string;
  color: string;
  aliases: string[];
}

export const TOP_VIETNAM_BANKS: BankOption[] = [
  {
    code: 'VCB',
    name: 'Vietcombank',
    fullName: 'TMCP Ngoại Thương Việt Nam',
    logoUrl: 'https://cdn.vietqr.io/img/VCB.png',
    color: '#006B3F',
    aliases: ['vietcombank', 'vcb', 'ngoai thuong'],
  },
  {
    code: 'ICB',
    name: 'VietinBank',
    fullName: 'TMCP Công Thương Việt Nam',
    logoUrl: 'https://cdn.vietqr.io/img/ICB.png',
    color: '#005BAA',
    aliases: ['vietinbank', 'viettinbank', 'icb', 'ctg', 'cong thuong'],
  },
  {
    code: 'BIDV',
    name: 'BIDV',
    fullName: 'TMCP Đầu tư và Phát triển VN',
    logoUrl: 'https://cdn.vietqr.io/img/BIDV.png',
    color: '#00529C',
    aliases: ['bidv', 'dau tu va phat trien'],
  },
  {
    code: 'VBA',
    name: 'Agribank',
    fullName: 'NN & PTNT Việt Nam',
    logoUrl: 'https://cdn.vietqr.io/img/VBA.png',
    color: '#AE1C3F',
    aliases: ['agribank', 'vba', 'nong nghiep'],
  },
  {
    code: 'TCB',
    name: 'Techcombank',
    fullName: 'TMCP Kỹ Thương Việt Nam',
    logoUrl: 'https://cdn.vietqr.io/img/TCB.png',
    color: '#E31837',
    aliases: ['techcombank', 'tcb', 'ky thuong'],
  },
  {
    code: 'MB',
    name: 'MB Bank',
    fullName: 'TMCP Quân Đội',
    logoUrl: 'https://cdn.vietqr.io/img/MB.png',
    color: '#141ED2',
    aliases: ['mb', 'mb bank', 'mbbank', 'quan doi'],
  },
  {
    code: 'ACB',
    name: 'ACB',
    fullName: 'TMCP Á Châu',
    logoUrl: 'https://cdn.vietqr.io/img/ACB.png',
    color: '#0054A6',
    aliases: ['acb', 'a chau'],
  },
  {
    code: 'VPB',
    name: 'VPBank',
    fullName: 'TMCP Việt Nam Thịnh Vượng',
    logoUrl: 'https://cdn.vietqr.io/img/VPB.png',
    color: '#008446',
    aliases: ['vpbank', 'vp bank', 'vpb', 'thinh vuong'],
  },
  {
    code: 'TPB',
    name: 'TPBank',
    fullName: 'TMCP Tiên Phong',
    logoUrl: 'https://cdn.vietqr.io/img/TPB.png',
    color: '#6C2C91',
    aliases: ['tpbank', 'tp bank', 'tpb', 'tien phong'],
  },
  {
    code: 'STB',
    name: 'Sacombank',
    fullName: 'TMCP Sài Gòn Thương Tín',
    logoUrl: 'https://cdn.vietqr.io/img/STB.png',
    color: '#00539F',
    aliases: ['sacombank', 'stb', 'sai gon thuong tin'],
  },
];

function normalizeBankStr(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

export function findMatchingBank(value: string): BankOption | undefined {
  const norm = normalizeBankStr(value);
  if (!norm) return undefined;
  return TOP_VIETNAM_BANKS.find(
    (b) =>
      normalizeBankStr(b.name) === norm ||
      normalizeBankStr(b.code) === norm ||
      b.aliases.some((a) => a === norm)
  );
}

function BankLogo({ bank }: { bank: BankOption }) {
  const [imgError, setImgError] = useState(false);

  if (imgError) {
    return (
      <span
        className="w-9 h-6 rounded-md flex items-center justify-center text-[10px] font-extrabold text-white shrink-0 tracking-tight"
        style={{ backgroundColor: bank.color }}
      >
        {bank.code}
      </span>
    );
  }

  return (
    <span className="w-9 h-6 rounded-md bg-white border border-gray-100 flex items-center justify-center overflow-hidden shrink-0 px-0.5">
      <img
        src={bank.logoUrl}
        alt={bank.name}
        className="w-full h-full object-contain"
        loading="lazy"
        onError={() => setImgError(true)}
      />
    </span>
  );
}

interface BankSelectProps {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
}

export function BankSelect({
  value,
  onChange,
  placeholder = '-- Chọn ngân hàng --',
}: BankSelectProps) {
  const matchedBank = findMatchingBank(value);
  const [isOtherMode, setIsOtherMode] = useState<boolean>(() => Boolean(value && !matchedBank));
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);
  const manualOtherRef = useRef(false);

  // Sync isOtherMode when external value changes (e.g. opening Edit modal for a different KTV)
  useEffect(() => {
    if (manualOtherRef.current) {
      manualOtherRef.current = false;
      return;
    }
    const match = findMatchingBank(value);
    if (match) {
      setIsOtherMode(false);
    } else if (value && value.trim()) {
      setIsOtherMode(true);
    } else {
      setIsOtherMode(false);
    }
  }, [value]);

  // Compute dropdown portal position (flips upward if near bottom of viewport)
  const updatePosition = () => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const dropdownHeight = 320;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < dropdownHeight && rect.top > spaceBelow;

    setDropdownStyle({
      position: 'fixed',
      left: rect.left,
      width: Math.max(rect.width, 260),
      zIndex: 9999,
      ...(openUpward
        ? { bottom: window.innerHeight - rect.top + 4 }
        : { top: rect.bottom + 4 }),
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    updatePosition();

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    const handleScrollOrResize = () => updatePosition();

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [isOpen]);

  const filteredBanks = TOP_VIETNAM_BANKS.filter((bank) => {
    const q = normalizeBankStr(searchTerm);
    if (!q) return true;
    return (
      normalizeBankStr(bank.name).includes(q) ||
      normalizeBankStr(bank.code).includes(q) ||
      normalizeBankStr(bank.fullName).includes(q) ||
      bank.aliases.some((a) => a.includes(q))
    );
  });

  const handleSelectBank = (bank: BankOption) => {
    setIsOtherMode(false);
    onChange(bank.name);
    setIsOpen(false);
    setSearchTerm('');
  };

  const handleSelectOther = () => {
    manualOtherRef.current = true;
    setIsOtherMode(true);
    if (matchedBank) {
      onChange('');
    }
    setIsOpen(false);
    setSearchTerm('');
    setTimeout(() => customInputRef.current?.focus(), 0);
  };

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="form-input w-full flex items-center justify-between gap-2 text-left bg-white cursor-pointer"
        style={{ minHeight: '40px', padding: '6px 12px' }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {matchedBank && !isOtherMode ? (
            <>
              <BankLogo bank={matchedBank} />
              <span className="text-sm font-semibold text-gray-800 truncate">{matchedBank.name}</span>
            </>
          ) : isOtherMode ? (
            <>
              <span className="w-7 h-6 rounded-md bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 shrink-0">
                <PencilLine size={13} />
              </span>
              <span className="text-sm font-semibold text-amber-700 truncate">
                {value ? `Khác: ${value}` : 'Khác (Tự nhập)'}
              </span>
            </>
          ) : (
            <>
              <Building2 size={16} className="text-gray-400 shrink-0" />
              <span className="text-sm text-gray-400 truncate">{placeholder}</span>
            </>
          )}
        </div>
        <ChevronDown
          size={16}
          className={`text-gray-400 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOtherMode && (
        <input
          ref={customInputRef}
          type="text"
          className="form-input mt-2 w-full"
          value={value}
          onChange={(e) => {
            manualOtherRef.current = true;
            onChange(e.target.value);
          }}
          placeholder="Nhập tên ngân hàng khác (VD: HDBank, VIB, OCB...)"
        />
      )}

      {isOpen &&
        createPortal(
          <div
            ref={dropdownRef}
            style={dropdownStyle}
            className="bg-white border border-gray-200 rounded-xl shadow-2xl overflow-hidden flex flex-col animate-fade-in"
          >
            {/* Search input */}
            <div className="p-2 border-b border-gray-100 bg-gray-50 flex items-center gap-2">
              <Search size={14} className="text-gray-400 shrink-0 ml-1" />
              <input
                type="text"
                autoFocus
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Tìm ngân hàng (VCB, MB, Techcombank...)"
                className="w-full text-xs bg-transparent outline-none py-1 text-gray-800 placeholder:text-gray-400"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="text-gray-400 hover:text-gray-600 text-xs px-1 font-bold cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Bank list */}
            <div className="overflow-y-auto max-h-60 p-1.5 space-y-0.5">
              {filteredBanks.length > 0 ? (
                filteredBanks.map((bank) => {
                  const isSelected = !isOtherMode && matchedBank?.code === bank.code;
                  return (
                    <button
                      key={bank.code}
                      type="button"
                      onClick={() => handleSelectBank(bank)}
                      className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left transition cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50 text-[#1B3A6B]'
                          : 'hover:bg-gray-50 text-gray-800'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <BankLogo bank={bank} />
                        <div className="min-w-0">
                          <div className="text-xs font-bold leading-tight truncate">{bank.name}</div>
                          <div className="text-[11px] text-gray-400 truncate leading-tight mt-0.5">
                            {bank.fullName}
                          </div>
                        </div>
                      </div>
                      {isSelected && <Check size={15} className="text-blue-600 shrink-0" />}
                    </button>
                  );
                })
              ) : (
                <div className="py-4 px-3 text-center text-xs text-gray-400">
                  Không tìm thấy "{searchTerm}". Hãy chọn mục <b>Khác</b> bên dưới để tự nhập.
                </div>
              )}

              {/* Option: Khác */}
              <div className="border-t border-gray-100 mt-1 pt-1">
                <button
                  type="button"
                  onClick={handleSelectOther}
                  className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left transition cursor-pointer ${
                    isOtherMode
                      ? 'bg-amber-50 text-amber-800 font-bold'
                      : 'hover:bg-amber-50/70 text-amber-700 font-semibold'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="w-9 h-6 rounded-md bg-amber-100/80 border border-amber-200 flex items-center justify-center text-amber-700 shrink-0">
                      <PencilLine size={13} />
                    </span>
                    <div>
                      <div className="text-xs font-bold leading-tight">Khác</div>
                      <div className="text-[11px] text-amber-600/80 leading-tight mt-0.5">
                        Tự nhập tên ngân hàng khác
                      </div>
                    </div>
                  </div>
                  {isOtherMode && <Check size={15} className="text-amber-600 shrink-0" />}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
