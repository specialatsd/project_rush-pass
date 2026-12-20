// Tailwind CDN 설정 (head에서 로드되므로 tailwind 객체 준비 시 즉시 반영)
if (window.tailwind) {
  window.tailwind.config = {
    theme: {
      extend: {
        fontFamily: {
          sans: ['Pretendard', '-apple-system', 'BlinkMacSystemFont', 'system-ui', 'Roboto', 'sans-serif'],
          display: ['Montserrat', 'Pretendard', 'sans-serif'],
        },
        colors: {
          volt: '#CCFF00',
          voltHover: '#B8E600',
          darkBg: '#09090B',
          cardBg: '#121318',
        },
        animation: {
          'pulse-glow': 'pulseGlow 2.5s infinite ease-in-out',
          'slide-up': 'slideUp 0.45s cubic-bezier(0.16, 1, 0.3, 1) forwards',
          'fade-in': 'fadeIn 0.35s ease-out forwards',
        },
        keyframes: {
          pulseGlow: {
            '0%, 100%': { boxShadow: '0 0 25px rgba(204, 255, 0, 0.35), 0 0 60px rgba(204, 255, 0, 0.1)' },
            '50%': { boxShadow: '0 0 40px rgba(204, 255, 0, 0.65), 0 0 90px rgba(204, 255, 0, 0.25)' },
          },
          slideUp: {
            '0%': { opacity: '0', transform: 'translateY(24px) scale(0.96)' },
            '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
          },
          fadeIn: {
            '0%': { opacity: '0' },
            '100%': { opacity: '1' },
          },
        },
      },
    },
  };
}

// 상태 관리 변수
let remainingTickets = 27;
let isIssuing = false;
let currentTicketData = {
  serial: '',
  issuedAt: '',
};

/**
 * 뷰 전환 함수 ('promo': 메인 홍보 사이트 / 'event': 이벤트 티켓 발급 페이지)
 */
function switchView(viewName) {
  const promoView = document.getElementById('promo-view');
  const eventView = document.getElementById('event-view');
  const navEventTab = document.getElementById('nav-event-tab');

  if (viewName === 'event') {
    promoView.classList.add('hidden');
    eventView.classList.remove('hidden');
    if (navEventTab) navEventTab.classList.add('text-volt');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } else {
    eventView.classList.add('hidden');
    promoView.classList.remove('hidden');
    if (navEventTab) navEventTab.classList.remove('text-volt');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

/**
 * 홍보 페이지 내 특정 섹션으로 부드럽게 스크롤 이동
 */
function navigateToSection(sectionId) {
  const promoView = document.getElementById('promo-view');
  if (promoView.classList.contains('hidden')) {
    switchView('promo');
    setTimeout(() => {
      const el = document.getElementById(sectionId);
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }, 50);
  } else {
    const el = document.getElementById(sectionId);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  }
}

/**
 * 모바일 드롭다운 메뉴 토글
 */
function toggleMobileMenu() {
  const menu = document.getElementById('mobile-menu');
  menu.classList.toggle('hidden');
}

/**
 * 고유 시리얼 번호 생성 (예: RP-2026-4918)
 */
function generateSerialNumber() {
  const randomNum = Math.floor(1000 + Math.random() * 9000);
  return `RP-2026-${randomNum}`;
}

/**
 * 현재 날짜 및 시간 포맷팅 (YYYY.MM.DD HH:MM)
 */
function getFormattedDateTime() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  return `${year}.${month}.${day} ${hours}:${minutes}`;
}

/**
 * SVG 바코드 패턴 동적 생성
 */
function renderBarcodeSVG(seedText) {
  const svg = document.getElementById('barcode-svg');
  svg.innerHTML = '';
  let x = 6;
  for (let i = 0; i < 42; i++) {
    const charCode = seedText.charCodeAt(i % seedText.length);
    const width = ((charCode + i * 7) % 3) + 1.5;
    const gap = ((charCode + i * 3) % 3) + 2;
    if (x + width > 234) break;

    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', x);
    rect.setAttribute('y', '2');
    rect.setAttribute('width', width);
    rect.setAttribute('height', '46');
    rect.setAttribute('fill', '#09090B');
    svg.appendChild(rect);

    x += width + gap;
  }
}

/**
 * 페이지 로드 시 실제 WAS 상태 및 누적 발급 수량 동기화
 */
async function syncPublicServiceStatus() {
  try {
    const res = await fetch('/api/user/status');
    if (!res.ok) return;
    const data = await res.json();
    const calculatedRemaining = Math.max(1, 100 - (data.total_queue_issued || 0));
    remainingTickets = calculatedRemaining;
    const countEl = document.getElementById('remaining-count');
    if (countEl) countEl.textContent = remainingTickets;
  } catch (err) {
    // 백엔드 미연결 로컬 단독 미리보기 시 기본값(27) 유지
  }
}
window.addEventListener('DOMContentLoaded', syncPublicServiceStatus);

/**
 * "발급받기" 버튼 클릭 핸들러 (실제 WAS /api/user/queue/enter 연동 + 오프라인 폴백)
 */
async function handleIssueTicket() {
  if (isIssuing) return;
  isIssuing = true;

  const btn = document.getElementById('issue-btn');
  const btnText = document.getElementById('btn-text');
  const btnIcon = document.getElementById('btn-icon');
  const btnSpinner = document.getElementById('btn-spinner');

  btn.classList.remove('animate-pulse-glow');
  btnText.textContent = '발급 중...';
  btnIcon.classList.add('hidden');
  btnSpinner.classList.remove('hidden');

  try {
    let serial = generateSerialNumber();
    const issuedAt = getFormattedDateTime();

    try {
      const response = await fetch('/api/user/queue/enter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (response.ok) {
        const apiData = await response.json();
        if (apiData.ticket_code) {
          serial = apiData.ticket_code;
        }
        console.info(`[RUSH PASS] 티켓 발급 완료 - 처리 Pod: ${apiData.handled_by_pod}, 순번: #${apiData.queue_number}`);
      }
    } catch (apiError) {
      console.warn('백엔드 API 미연결 상태 - 로컬 시리얼 번호로 발급 대체:', apiError);
    }

    currentTicketData = { serial, issuedAt };

    document.getElementById('ticket-serial').textContent = serial;
    document.getElementById('ticket-date').textContent = issuedAt;
    document.getElementById('barcode-text').textContent = serial;
    renderBarcodeSVG(serial);

    if (remainingTickets > 1) {
      remainingTickets -= 1;
      document.getElementById('remaining-count').textContent = remainingTickets;
    }

    document.getElementById('ticket-modal').classList.remove('hidden');
  } catch (error) {
    console.error('티켓 발급 중 오류 발생:', error);
  } finally {
    btn.classList.add('animate-pulse-glow');
    btnText.textContent = '발급받기';
    btnIcon.classList.remove('hidden');
    btnSpinner.classList.add('hidden');
    isIssuing = false;
  }
}

/**
 * 티켓 모달 닫기
 */
function closeTicketModal() {
  document.getElementById('ticket-modal').classList.add('hidden');
  document.getElementById('toast-msg').classList.add('opacity-0');
}

/**
 * HTML5 Canvas를 이용한 티켓 PNG 이미지 생성 및 다운로드
 */
function downloadTicketImage() {
  try {
    const canvas = document.getElementById('ticket-canvas');
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#09090B';
    ctx.fillRect(0, 0, 600, 820);

    ctx.fillStyle = '#121318';
    roundRect(ctx, 40, 40, 520, 740, 32, true, false);

    ctx.fillStyle = '#CCFF00';
    roundRectTop(ctx, 40, 40, 520, 150, 32);

    ctx.fillStyle = '#09090B';
    ctx.font = 'italic 900 18px Montserrat, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('RUSH PASS', 76, 95);

    ctx.font = '900 32px Pretendard, sans-serif';
    ctx.fillText('VIP 1일 무료 이용권', 76, 145);

    const rows = [
      { label: '이벤트 혜택', value: '헬스 1일권 + 인바디 측정', highlight: false },
      { label: '티켓 번호', value: currentTicketData.serial, highlight: true },
      { label: '발급 일시', value: currentTicketData.issuedAt, highlight: false },
    ];

    let startY = 260;
    rows.forEach((row, idx) => {
      ctx.fillStyle = '#A1A1AA';
      ctx.font = '500 20px Pretendard, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(row.label, 76, startY);

      ctx.fillStyle = row.highlight ? '#CCFF00' : '#FFFFFF';
      ctx.font = '700 22px Pretendard, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(row.value, 524, startY);

      if (idx < rows.length - 1) {
        ctx.strokeStyle = 'rgba(255,255,255,0.1)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(76, startY + 28);
        ctx.lineTo(524, startY + 28);
        ctx.stroke();
      }
      startY += 80;
    });

    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.setLineDash([10, 10]);
    ctx.beginPath();
    ctx.moveTo(65, 510);
    ctx.lineTo(535, 510);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#09090B';
    ctx.beginPath();
    ctx.arc(40, 510, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(560, 510, 20, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    roundRect(ctx, 76, 550, 448, 125, 16, true, false);

    let bx = 105;
    for (let i = 0; i < 48; i++) {
      const code = currentTicketData.serial.charCodeAt(i % currentTicketData.serial.length);
      const bw = ((code + i * 7) % 4) + 2;
      const bgap = ((code + i * 3) % 4) + 3;
      if (bx + bw > 495) break;
      ctx.fillStyle = '#09090B';
      ctx.fillRect(bx, 568, bw, 65);
      bx += bw + bgap;
    }

    ctx.fillStyle = '#09090B';
    ctx.font = '700 18px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(currentTicketData.serial, 300, 658);

    ctx.fillStyle = '#A1A1AA';
    ctx.font = '400 16px Pretendard, sans-serif';
    ctx.fillText('인포데스크에 본 티켓 이미지를 제시해 주세요. (발급 후 7일 이내 사용)', 300, 725);

    const link = document.createElement('a');
    link.download = `RUSHPASS-TICKET-${currentTicketData.serial}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();

    const toast = document.getElementById('toast-msg');
    toast.classList.remove('opacity-0');
    setTimeout(() => toast.classList.add('opacity-0'), 3000);
  } catch (err) {
    console.error('이미지 저장 실패:', err);
  }
}

function roundRect(ctx, x, y, width, height, radius, fill, stroke) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  if (fill) ctx.fill();
  if (stroke) ctx.stroke();
}

function roundRectTop(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height);
  ctx.lineTo(x, y + height);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fill();
}