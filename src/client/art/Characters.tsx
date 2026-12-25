import React from 'react';
import type { CSSProperties } from 'react';
import { cx } from '../util';

export type CharMood = 'idle' | 'talk' | 'happy' | 'suspicious' | 'shocked' | 'defeat';
type Expr = CharMood;

const OL = '#0A0D12';

interface Art {
  brow: string;
  body: React.ReactNode;
  head: React.ReactNode;
  front?: React.ReactNode;
  behind?: React.ReactNode;
}

function Face({ expr, brow }: { expr: Expr; brow: string }) {
  return (
    <g className="ch-face">
      {expr === 'happy' ? (
        <g fill="none" stroke="#141821" strokeWidth="2.7" strokeLinecap="round">
          <path d="M44.5 56.5 Q49.5 49 54.5 56.5" />
          <path d="M65.5 56.5 Q70.5 49 75.5 56.5" />
        </g>
      ) : expr === 'shocked' ? (
        <g>
          <circle cx="49.5" cy="55" r="5.6" fill="#fff" stroke="#141821" strokeWidth="1.5" />
          <circle cx="70.5" cy="55" r="5.6" fill="#fff" stroke="#141821" strokeWidth="1.5" />
          <circle cx="49.5" cy="55.5" r="2.4" fill="#141821" />
          <circle cx="70.5" cy="55.5" r="2.4" fill="#141821" />
        </g>
      ) : expr === 'defeat' ? (
        <g fill="none" stroke="#141821" strokeWidth="2.5" strokeLinecap="round">
          <path d="M44.5 54.5 Q49.5 59.5 54.5 54.5" />
          <path d="M65.5 54.5 Q70.5 59.5 75.5 54.5" />
        </g>
      ) : expr === 'suspicious' ? (
        <g>
          <path d="M44 56 Q49.5 51.5 55 56 Q49.5 59.5 44 56Z" fill="#141821" />
          <path d="M65 56 Q70.5 51.5 76 56 Q70.5 59.5 65 56Z" fill="#141821" />
          <circle cx="50.5" cy="55" r="1" fill="#fff" opacity=".8" />
          <circle cx="72" cy="55" r="1" fill="#fff" opacity=".8" />
        </g>
      ) : (
        <g className="ch-eyes">
          <ellipse cx="49.5" cy="55" rx="4.2" ry="5.2" fill="#141821" />
          <ellipse cx="70.5" cy="55" rx="4.2" ry="5.2" fill="#141821" />
          <circle cx="51" cy="53.2" r="1.35" fill="#fff" opacity=".92" />
          <circle cx="72" cy="53.2" r="1.35" fill="#fff" opacity=".92" />
        </g>
      )}
      {expr === 'suspicious' ? (
        <g stroke={brow} strokeWidth="2.3" strokeLinecap="round"><path d="M43 45.5 L55 49" /><path d="M77 45.5 L65 49" /></g>
      ) : expr === 'shocked' || expr === 'happy' ? (
        <g stroke={brow} strokeWidth="2" strokeLinecap="round" fill="none"><path d="M44 43 Q49.5 40 55 43" /><path d="M65 43 Q70.5 40 76 43" /></g>
      ) : expr === 'defeat' ? (
        <g stroke={brow} strokeWidth="2" strokeLinecap="round" fill="none"><path d="M44 47.5 Q49.5 45.5 55 47" /><path d="M65 47 Q70.5 45.5 76 47.5" /></g>
      ) : (
        <g stroke={brow} strokeWidth="2" strokeLinecap="round" fill="none"><path d="M44.5 46 Q49.5 43.5 54.5 45.5" /><path d="M65.5 45.5 Q70.5 43.5 75.5 46" /></g>
      )}
      <g className="ch-mouth">
        {expr === 'happy' ? (
          <g>
            <path d="M51 68 Q60 80 69 68 Z" fill="#2A1116" stroke={OL} strokeWidth="1.2" />
            <path d="M55.5 74 Q60 77 64.5 74 Q60 72.6 55.5 74Z" fill="#D95F76" />
          </g>
        ) : expr === 'shocked' ? (
          <ellipse cx="60" cy="72" rx="4" ry="5.2" fill="#2A1116" />
        ) : expr === 'talk' ? (
          <g>
            <ellipse cx="60" cy="71" rx="3.7" ry="4.3" fill="#2A1116" />
            <ellipse cx="60" cy="73.2" rx="2" ry="1.2" fill="#C4576A" />
          </g>
        ) : expr === 'suspicious' ? (
          <path d="M53 71.5 Q60 68 67 71.5" fill="none" stroke="#2A1116" strokeWidth="2.4" strokeLinecap="round" />
        ) : expr === 'defeat' ? (
          <path d="M53 74 Q60 68.5 67 74" fill="none" stroke="#2A1116" strokeWidth="2.2" strokeLinecap="round" />
        ) : (
          <path d="M53 69.5 Q60 74.5 67 69.5" fill="none" stroke="#2A1116" strokeWidth="2.2" strokeLinecap="round" />
        )}
      </g>
    </g>
  );
}

const S = { stroke: OL, strokeWidth: 2.2 } as const;

// ---------------- 16 original characters ----------------

function executive(): Art {
  const skin = '#E8C6A4', shade = '#C99F7C', hair = '#242B36';
  return {
    brow: '#3A2E22',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M18 140 C18 108 36 94 60 94 C84 94 102 108 102 140 Z" fill="#2c3440" {...S} />
        <path d="M46 95 L60 121 L38 126 Z" fill="#3c4757" {...S} strokeWidth={1.8} />
        <path d="M74 95 L60 121 L82 126 Z" fill="#3c4757" {...S} strokeWidth={1.8} />
        <path d="M48 94 L60 120 L72 94 Z" fill="#F2F4F7" {...S} strokeWidth={1.8} />
        <path d="M60 103 L65 109 L62.5 131 L57.5 131 L55 109 Z" fill="#FF4057" {...S} strokeWidth={1.6} />
        <path d="M76 111 L85 113 L84 117 L77 116 Z" fill="#FF4057" />
        <circle cx="77" cy="121" r="2.2" fill="#F5C451" />
        <path d="M22 137 L98 137" stroke="#141920" strokeWidth="3" opacity=".7" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M37 50 C34 28 48 18 63 19 C80 20 88 32 85 50 C80 40 74 34 64 34 C53 34 45 39 37 50 Z" fill={hair} {...S} />
        <path d="M48 25 Q58 20 68 23" stroke="#3C4656" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      </>
    ),
    front: <path d="M37 50 C42 42 50 38 58 37 L55 44 C50 44 43 46 37 50 Z" fill={hair} {...S} strokeWidth={1.8} />,
  };
}

function magician(): Art {
  const skin = '#EBC8A8', shade = '#C9A180', hair = '#231433';
  return {
    brow: '#2A1830',
    behind: <path d="M29 48 C22 92 30 116 40 122 L80 122 C90 116 98 92 91 48 Z" fill={hair} {...S} />,
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M18 140 C18 108 34 96 60 96 C86 96 102 108 102 140 Z" fill="#4a2a7a" {...S} />
        <path d="M48 96 L36 82 L54 90 Z" fill="#63389e" {...S} strokeWidth={1.8} />
        <path d="M72 96 L84 82 L66 90 Z" fill="#63389e" {...S} strokeWidth={1.8} />
        <path d="M47 98 Q60 106 73 98 L74 106 Q60 114 46 106 Z" fill="#F5C451" {...S} strokeWidth={1.8} />
        <circle cx="60" cy="110" r="4.6" fill="#FF4057" {...S} strokeWidth={1.6} />
        <circle cx="58.6" cy="108.6" r="1.4" fill="#FFE49A" />
        <path d="M24 132 Q34 124 44 132 M76 132 Q86 124 96 132" stroke="#F5C451" strokeWidth="2" fill="none" strokeLinecap="round" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M36 49 C35 34 45 30 60 31 C75 30 85 34 84 49 C82 61 82 72 86 82 L78 78 C76 66 78 54 76 44 C68 42 52 42 44 44 C42 54 44 66 42 78 L34 82 C38 72 38 61 36 49 Z" fill={hair} {...S} />
        <circle cx="34" cy="66" r="2" fill="#F5C451" />
        <circle cx="86" cy="66" r="2" fill="#F5C451" />
        <circle cx="44" cy="63" r="3.2" fill="#E58C8C" opacity=".35" />
        <circle cx="76" cy="63" r="3.2" fill="#E58C8C" opacity=".35" />
      </>
    ),
    front: (
      <>
        <ellipse cx="60" cy="25" rx="37" ry="7.5" fill="#1B1430" {...S} />
        <path d="M42 25 L44 3 Q60 -1 76 3 L78 25 Z" fill="#2B1B4A" {...S} />
        <path d="M42.6 18 L77.4 18 L77.8 25 L42.2 25 Z" fill="#F5C451" {...S} strokeWidth={1.6} />
        <path d="M60 6.5 L62 10.5 L66 11 L63 13.8 L63.8 18 L60 16 L56.2 18 L57 13.8 L54 11 L58 10.5 Z" fill="#FFE49A" />
      </>
    ),
  };
}

function detective(): Art {
  const skin = '#D8B08C', shade = '#B78E6A', hair = '#4A3323';
  return {
    brow: '#4A3323',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M16 140 C18 106 38 94 60 94 C82 94 102 106 104 140 Z" fill="#8a6a45" {...S} />
        <path d="M46 95 L60 117 L38 124 Z" fill="#a38258" {...S} strokeWidth={1.8} />
        <path d="M74 95 L60 117 L82 124 Z" fill="#a38258" {...S} strokeWidth={1.8} />
        <path d="M50 95 L60 114 L70 95 Z" fill="#2E333B" {...S} strokeWidth={1.6} />
        <path d="M60 104 L63.5 109 L62 126 L58 126 L56.5 109 Z" fill="#C9B28B" {...S} strokeWidth={1.4} />
        <path d="M16 128 L104 128 L104 136 L16 136 Z" fill="#5d4027" {...S} strokeWidth={1.6} />
        <rect x="55" y="127" width="10" height="10" rx="1.5" fill="#C9B28B" {...S} strokeWidth={1.4} />
        <circle cx="40" cy="119" r="2" fill="#C9B28B" /><circle cx="80" cy="119" r="2" fill="#C9B28B" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M35 46 C34 34 42 30 46 32 L74 32 C78 30 86 34 85 46 L82 54 L38 54 Z" fill={hair} {...S} strokeWidth={1.8} />
        <path d="M40 68 Q60 86 80 68" stroke="#7a6048" strokeWidth="4" fill="none" opacity=".45" strokeLinecap="round" />
      </>
    ),
    front: (
      <>
        <ellipse cx="60" cy="30" rx="39" ry="9" fill="#5d4027" {...S} />
        <path d="M38 30 C38 12 46 5 60 5 C74 5 82 12 82 30 Z" fill="#6b4a2e" {...S} />
        <path d="M39 24 L81 24 L81.7 30 L38.3 30 Z" fill="#2b1c10" />
        <path d="M49 10 Q60 16 71 10" stroke="#3a2816" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <path d="M50 66 Q55 62.5 60 65 Q65 62.5 70 66 Q65 68 60 67 Q55 68 50 66 Z" fill={hair} {...S} strokeWidth={1.2} />
      </>
    ),
  };
}

function royal(): Art {
  const skin = '#F2D3B3', shade = '#D4B391', hair = '#6E3A1E';
  return {
    brow: '#5A2E18',
    behind: (
      <>
        <path d="M27 46 C20 78 26 108 34 118 C42 104 36 76 38 58 C44 44 76 44 82 58 C84 76 78 104 86 118 C94 108 100 78 93 46 C90 22 30 22 27 46 Z" fill={hair} {...S} />
        <path d="M28 76 Q22 90 28 102 M92 76 Q98 90 92 102" stroke="#8A4C28" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      </>
    ),
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M22 140 C22 110 38 97 60 97 C82 97 98 110 98 140 Z" fill="#8e1b2c" {...S} />
        <circle cx="32" cy="104" r="10" fill="#a82236" {...S} strokeWidth={2} />
        <circle cx="88" cy="104" r="10" fill="#a82236" {...S} strokeWidth={2} />
        <path d="M44 99 Q60 113 76 99" stroke="#F5C451" strokeWidth="4" fill="none" />
        <path d="M24 134 Q40 128 56 136 M64 136 Q80 128 96 134" stroke="#F5C451" strokeWidth="2" fill="none" opacity=".8" />
        {[52, 56, 60, 64, 68].map((x, i) => (
          <circle key={i} cx={x} cy={i === 2 ? 106 : 103.4} r="2" fill="#FFF3D6" stroke={OL} strokeWidth="1" />
        ))}
      </>
    ),
    head: (
      <>
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <circle cx="34" cy="63" r="3.2" fill="#F5C451" {...S} strokeWidth={1.2} />
        <circle cx="86" cy="63" r="3.2" fill="#F5C451" {...S} strokeWidth={1.2} />
        <circle cx="43" cy="63" r="3.2" fill="#E58C8C" opacity=".4" />
        <circle cx="77" cy="63" r="3.2" fill="#E58C8C" opacity=".4" />
      </>
    ),
    front: (
      <>
        <path d="M38 24 L42 5 L51 15 L60 1 L69 15 L78 5 L82 24 Z" fill="#F5C451" {...S} />
        <circle cx="60" cy="18" r="3" fill="#FF4057" {...S} strokeWidth={1.2} />
        <circle cx="44.5" cy="21" r="2" fill="#629BFF" /><circle cx="75.5" cy="21" r="2" fill="#35D69A" />
        <path d="M37 46 C37 34 44 30 52 32 C50 22 70 22 68 32 C76 30 83 34 83 46 C78 38 70 36 60 36 C50 36 42 38 37 46 Z" fill={hair} {...S} strokeWidth={1.8} />
      </>
    ),
  };
}

function strategist(): Art {
  const skin = '#E6C2A2', shade = '#C4A17F', hair = '#161A22';
  return {
    brow: '#161A22',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M20 140 C20 108 38 95 60 95 C82 95 100 108 100 140 Z" fill="#1f3556" {...S} />
        <path d="M47 95 L60 113 L41 120 Z" fill="#2A4670" {...S} strokeWidth={1.8} />
        <path d="M73 95 L60 113 L79 120 Z" fill="#2A4670" {...S} strokeWidth={1.8} />
        <path d="M50 95 L60 111 L70 95 Z" fill="#DCE6F5" {...S} strokeWidth={1.6} />
        <rect x="57.5" y="104" width="5" height="24" fill="#629BFF" {...S} strokeWidth={1.4} />
        <path d="M74 112 L84 112 L83 118 L76 118 Z" fill="#629BFF" />
        <circle cx="60" cy="134" r="2" fill="#F5C451" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M34 49 C32 24 46 16 62 17 C80 18 88 30 86 50 C82 40 76 36 68 35 C58 34 46 38 40 50 Z" fill={hair} {...S} />
      </>
    ),
    front: (
      <>
        <path d="M45 37 C50 36 56 37 60 40 L53 52 L48 42 Z" fill={hair} {...S} strokeWidth={1.6} />
        <g fill="rgba(98,155,255,.14)" stroke="#629BFF" strokeWidth="2.2">
          <rect x="40" y="49" width="17" height="12" rx="3.5" />
          <rect x="63" y="49" width="17" height="12" rx="3.5" />
        </g>
        <path d="M57 54.5 Q60 53 63 54.5 M40 54 L35 52 M80 54 L85 52" stroke="#629BFF" strokeWidth="2" fill="none" strokeLinecap="round" />
        <path d="M43 52 L47 52 M66 52 L70 52" stroke="#fff" strokeWidth="1.4" opacity=".7" strokeLinecap="round" />
      </>
    ),
  };
}

function scientist(): Art {
  const skin = '#F0C9A8', shade = '#CFA786', hair = '#6B4A2E';
  return {
    brow: '#5A3D26',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M16 140 C18 108 38 95 60 95 C82 95 102 108 104 140 Z" fill="#E4EAF1" {...S} />
        <path d="M46 95 L60 114 L38 122 Z" fill="#F4F7FA" {...S} strokeWidth={1.8} />
        <path d="M74 95 L60 114 L82 122 Z" fill="#F4F7FA" {...S} strokeWidth={1.8} />
        <path d="M49 95 L60 113 L71 95 Z" fill="#35d69a" {...S} strokeWidth={1.6} />
        <circle cx="60" cy="112" r="3.4" fill="#0E8A63" {...S} strokeWidth={1.4} />
        <rect x="78" y="108" width="5" height="15" rx="1.5" fill="#629BFF" {...S} strokeWidth={1.2} />
        <rect x="73" y="116" width="15" height="16" rx="2" fill="none" stroke="#9AA7B6" strokeWidth="1.6" />
        <path d="M24 133 L96 133" stroke="#C5CFDA" strokeWidth="2" opacity=".7" />
      </>
    ),
    head: (
      <>
        <circle cx="60" cy="13" r="10" fill={hair} {...S} />
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M34 49 C32 28 46 20 60 21 C76 20 88 30 86 50 C82 38 74 34 60 34 C46 34 40 38 34 49 Z" fill={hair} {...S} />
        <circle cx="43" cy="63" r="3.2" fill="#E58C8C" opacity=".4" />
        <circle cx="77" cy="63" r="3.2" fill="#E58C8C" opacity=".4" />
      </>
    ),
    front: (
      <>
        <path d="M33 30 Q60 24 87 30" stroke="#7A5A3A" strokeWidth="5" fill="none" strokeLinecap="round" />
        <circle cx="47" cy="29" r="9.5" fill="rgba(53,214,154,.35)" stroke="#C9D3DD" strokeWidth="3.2" />
        <circle cx="73" cy="29" r="9.5" fill="rgba(53,214,154,.35)" stroke="#C9D3DD" strokeWidth="3.2" />
        <circle cx="47" cy="29" r="9.5" fill="none" stroke={OL} strokeWidth="1.4" />
        <circle cx="73" cy="29" r="9.5" fill="none" stroke={OL} strokeWidth="1.4" />
        <path d="M56.5 29 H63.5" stroke="#C9D3DD" strokeWidth="3" />
        <path d="M42 25 Q47 22 51 25" stroke="#fff" strokeWidth="1.6" fill="none" opacity=".8" strokeLinecap="round" />
        <path d="M68 25 Q73 22 77 25" stroke="#fff" strokeWidth="1.6" fill="none" opacity=".8" strokeLinecap="round" />
      </>
    ),
  };
}

function agent(): Art {
  const skin = '#C99F7E', shade = '#A87F60', hair = '#1A1D22';
  return {
    brow: '#111418',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M20 140 C20 108 38 95 60 95 C82 95 100 108 100 140 Z" fill="#15181d" {...S} />
        <path d="M46 95 L60 118 L38 124 Z" fill="#232830" {...S} strokeWidth={1.8} />
        <path d="M74 95 L60 118 L82 124 Z" fill="#232830" {...S} strokeWidth={1.8} />
        <path d="M50 95 L60 113 L70 95 Z" fill="#9CA6B8" {...S} strokeWidth={1.6} />
        <path d="M60 104 L64 110 L62.5 134 L57.5 134 L56 110 Z" fill="#0F1216" {...S} strokeWidth={1.4} />
        <circle cx="76" cy="114" r="2.2" fill="#9CA6B8" />
        <path d="M24 137 L96 137" stroke="#2B323C" strokeWidth="2.4" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M34 48 C33 24 48 15 62 16 C78 17 87 28 86 48 C80 36 72 32 62 32 C50 32 42 36 34 48 Z" fill={hair} {...S} />
      </>
    ),
    front: (
      <>
        <path d="M84 54 Q92 58 89 66" stroke="#9CA6B8" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        <circle cx="89" cy="68" r="2" fill="#9CA6B8" />
        <g fill="#07090C" stroke="#9CA6B8" strokeWidth="1.7">
          <rect x="38" y="47" width="21" height="13" rx="4.5" />
          <rect x="61" y="47" width="21" height="13" rx="4.5" />
        </g>
        <path d="M59 52 Q60 50.5 61 52 M38 52 L34 54 M82 52 L86 54" stroke="#9CA6B8" strokeWidth="2" fill="none" />
        <path d="M42 50 L49 50 M65 50 L72 50" stroke="#fff" strokeWidth="1.5" opacity=".5" strokeLinecap="round" />
      </>
    ),
  };
}

function gambler(): Art {
  const skin = '#E0B48F', shade = '#BE9570', hair = '#3E2A1A';
  return {
    brow: '#3E2A1A',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M18 140 C18 108 36 94 60 94 C84 94 102 108 102 140 Z" fill="#1c5b45" {...S} />
        <path d="M46 95 L60 122 L38 128 Z" fill="#267a5d" {...S} strokeWidth={1.8} />
        <path d="M74 95 L60 122 L82 128 Z" fill="#267a5d" {...S} strokeWidth={1.8} />
        <path d="M48 94 L60 121 L72 94 Z" fill="#c0392b" {...S} strokeWidth={1.8} />
        <path d="M50 100 Q60 112 70 100" stroke="#F5C451" strokeWidth="2.6" fill="none" />
        <circle cx="60" cy="112" r="2.6" fill="#F5C451" {...S} strokeWidth="1.2" />
        <circle cx="44" cy="120" r="2.3" fill="#F5C451" /><circle cx="76" cy="120" r="2.3" fill="#F5C451" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M35 46 C35 38 40 32 44 33 L44 42 Z M85 46 C85 38 80 32 76 33 L76 42 Z" fill={hair} {...S} strokeWidth={1.6} />
      </>
    ),
    front: (
      <>
        <path d="M34 30 C34 16 46 10 60 10 C74 10 86 16 86 30 Z" fill="#1c5b45" {...S} />
        <path d="M34 30 C42 26 50 28 60 29 C70 28 78 26 86 30 Q96 35 88 40 Q60 34 32 40 Q24 35 34 30 Z" fill="#123a2c" {...S} />
        <circle cx="60" cy="18" r="5" fill="#F5C451" {...S} strokeWidth="1.4" />
        <path d="M60 15.5 L61.4 17.6 L63.8 18 L62 20 L62.5 22.5 L60 21.2 L57.5 22.5 L58 20 L56.2 18 L58.6 17.6 Z" fill="#123a2c" />
        <path d="M50 66.5 Q55 62.5 60 65 Q65 62.5 70 66.5 Q65 68.5 60 67.4 Q55 68.5 50 66.5 Z" fill={hair} {...S} strokeWidth={1.2} />
      </>
    ),
  };
}

function pilot(): Art {
  const skin = '#D9AD87', shade = '#B78D69', hair = '#3A2516';
  return {
    brow: '#3A2516',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M18 140 C18 108 36 94 60 94 C84 94 102 108 102 140 Z" fill="#5a3a24" {...S} />
        <path d="M46 96 L60 120 L38 126 Z" fill="#77502f" {...S} strokeWidth={1.8} />
        <path d="M74 96 L60 120 L82 126 Z" fill="#77502f" {...S} strokeWidth={1.8} />
        <path d="M42 92 Q60 104 78 92 L80 104 Q60 116 40 104 Z" fill="#c9a35c" {...S} />
        <path d="M68 104 L78 128 L68 132 L62 106 Z" fill="#c9a35c" {...S} strokeWidth={1.8} />
        <path d="M60 120 L60 140" stroke="#2B1C10" strokeWidth="2.4" />
        <path d="M82 114 L88 117 L85 121 L80 118 Z" fill="#F5C451" {...S} strokeWidth="1.2" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M34 48 C32 40 38 34 42 34 L42 44 Z M86 48 C88 40 82 34 78 34 L78 44 Z" fill={hair} {...S} strokeWidth={1.6} />
      </>
    ),
    front: (
      <>
        <path d="M32 36 C32 17 46 8 60 8 C76 8 88 17 88 36 Z" fill="#5a3a24" {...S} />
        <path d="M44 15 Q53 10 63 11" stroke="#7A5234" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <rect x="31" y="30" width="58" height="10" rx="5" fill="#C9A35C" {...S} />
        <circle cx="47" cy="22" r="9" fill="rgba(154,214,245,.45)" stroke="#2B1C10" strokeWidth="3" />
        <circle cx="73" cy="22" r="9" fill="rgba(154,214,245,.45)" stroke="#2B1C10" strokeWidth="3" />
        <circle cx="47" cy="22" r="9" fill="none" stroke="#F5C451" strokeWidth="1.2" />
        <circle cx="73" cy="22" r="9" fill="none" stroke="#F5C451" strokeWidth="1.2" />
        <path d="M56 22 H64" stroke="#2B1C10" strokeWidth="3" />
        <path d="M42 19 Q46 16 50 19 M68 19 Q72 16 76 19" stroke="#fff" strokeWidth="1.5" fill="none" opacity=".8" strokeLinecap="round" />
      </>
    ),
  };
}

function inventor(): Art {
  const skin = '#E8BD97', shade = '#C69A74', hair = '#C9682A';
  return {
    brow: '#A5531F',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M18 140 C18 108 36 94 60 94 C84 94 102 108 102 140 Z" fill="#F2E7D5" {...S} />
        <path d="M40 96 L44 140 L76 140 L80 96 L70 96 L68 140 L52 140 L50 96 Z" fill="#3B4654" {...S} strokeWidth={1.8} />
        <path d="M46 95 L50 116 M74 95 L70 116" stroke="#C9682A" strokeWidth="6" strokeLinecap="round" />
        <path d="M46 95 L50 116 M74 95 L70 116" stroke={OL} strokeWidth="1.4" strokeLinecap="round" opacity=".5" />
        <rect x="52" y="100" width="16" height="14" rx="2" fill="#3B4654" {...S} strokeWidth="1.6" />
        <circle cx="60" cy="107" r="4" fill="#F5C451" {...S} strokeWidth="1.2" />
        <circle cx="60" cy="107" r="1.4" fill="#3B4654" />
        <path d="M78 114 L82 114 M77 118 L83 118" stroke="#8B98A8" strokeWidth="2" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M32 50 C26 30 38 16 48 20 L52 10 L60 20 L68 10 L72 20 C84 16 94 30 88 50 C82 38 74 34 60 34 C46 34 38 38 32 50 Z" fill={hair} {...S} />
        <circle cx="43" cy="64" r="1.2" fill="#B9866A" /><circle cx="46" cy="67" r="1.2" fill="#B9866A" /><circle cx="77" cy="64" r="1.2" fill="#B9866A" /><circle cx="74" cy="67" r="1.2" fill="#B9866A" />
      </>
    ),
    front: (
      <>
        <path d="M36 30 Q60 24 84 30" stroke="#8a5a20" strokeWidth="4.5" fill="none" />
        <circle cx="47" cy="27" r="8.5" fill="rgba(245,196,81,.4)" stroke="#8a5a20" strokeWidth="3" />
        <circle cx="73" cy="27" r="8.5" fill="rgba(245,196,81,.4)" stroke="#8a5a20" strokeWidth="3" />
        <path d="M56 27 H64" stroke="#8a5a20" strokeWidth="3" />
        <path d="M42 24 Q46 21 50 24 M68 24 Q72 21 76 24" stroke="#fff" strokeWidth="1.5" fill="none" opacity=".8" strokeLinecap="round" />
        <circle cx="36" cy="38" r="2.2" fill="#F5C451" {...S} strokeWidth="1" /><circle cx="84" cy="38" r="2.2" fill="#F5C451" {...S} strokeWidth="1" />
      </>
    ),
  };
}

function aristocrat(): Art {
  const skin = '#F0D5BC', shade = '#CFB49A', hair = '#E8E4DC';
  return {
    brow: '#C9C3B8',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M16 140 C18 108 36 94 60 94 C84 94 102 108 104 140 Z" fill="#4b2e5e" {...S} />
        <path d="M46 95 L60 122 L38 128 Z" fill="#5d3b73" {...S} strokeWidth={1.8} />
        <path d="M74 95 L60 122 L82 128 Z" fill="#5d3b73" {...S} strokeWidth={1.8} />
        <path d="M48 94 Q60 108 72 94 Q70 108 60 113 Q50 108 48 94 Z" fill="#e8d7a8" {...S} strokeWidth="1.8" />
        <path d="M60 106 L62.5 110 L60 114 L57.5 110 Z" fill="#F5C451" />
        <path d="M38 96 L34 128 M82 96 L86 128" stroke="#F5C451" strokeWidth="2.4" />
        <circle cx="29" cy="103" r="5" fill="#F5C451" {...S} strokeWidth="1.4" />
        <circle cx="91" cy="103" r="5" fill="#F5C451" {...S} strokeWidth="1.4" />
        <circle cx="60" cy="128" r="2.2" fill="#F5C451" /><circle cx="60" cy="137" r="2.2" fill="#F5C451" />
      </>
    ),
    head: (
      <>
        <circle cx="32" cy="42" r="7" fill={hair} {...S} strokeWidth={1.8} />
        <circle cx="30" cy="54" r="7.5" fill={hair} {...S} strokeWidth={1.8} />
        <circle cx="32" cy="66" r="7" fill={hair} {...S} strokeWidth={1.8} />
        <circle cx="88" cy="42" r="7" fill={hair} {...S} strokeWidth={1.8} />
        <circle cx="90" cy="54" r="7.5" fill={hair} {...S} strokeWidth={1.8} />
        <circle cx="88" cy="66" r="7" fill={hair} {...S} strokeWidth={1.8} />
        <ellipse cx="60" cy="52" rx="25" ry="28" fill={skin} {...S} />
        <path d="M35 46 C35 24 48 16 60 16 C72 16 85 24 85 46 C80 36 72 32 60 32 C48 32 40 36 35 46 Z" fill={hair} {...S} />
        <path d="M44 30 Q50 25 56 28 M64 28 Q70 25 76 30" stroke="#C9C3B8" strokeWidth="2" fill="none" strokeLinecap="round" />
      </>
    ),
    front: (
      <>
        <circle cx="71" cy="55" r="8.8" fill="rgba(255,255,255,.14)" stroke="#F5C451" strokeWidth="2.2" />
        <path d="M71 63.8 Q75 76 68 88" stroke="#F5C451" strokeWidth="1.3" fill="none" />
        <path d="M67 51 Q70 49 73 51" stroke="#fff" strokeWidth="1.4" fill="none" opacity=".8" strokeLinecap="round" />
        <path d="M52 66.5 Q56 64 60 66 Q64 64 68 66.5" stroke={hair} strokeWidth="2.4" fill="none" strokeLinecap="round" />
      </>
    ),
  };
}

function hacker(): Art {
  const skin = '#C9A58A', shade = '#A7836A', hair = '#101418';
  return {
    brow: '#0C0F12',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M18 140 C18 108 36 94 60 94 C84 94 102 108 102 140 Z" fill="#1A2028" {...S} />
        <path d="M40 96 Q38 110 42 124 L78 124 Q82 110 80 96 Q70 100 60 100 Q50 100 40 96 Z" fill="#232B35" {...S} strokeWidth="1.6" />
        <path d="M52 100 L50 120 M68 100 L70 120" stroke="#35d69a" strokeWidth="2.6" strokeLinecap="round" />
        <rect x="47" y="119" width="3" height="7" rx="1" fill="#35d69a" /><rect x="70" y="119" width="3" height="7" rx="1" fill="#35d69a" />
        <path d="M22 132 L34 132 L34 126 M86 126 L86 132 L98 132" stroke="#35d69a" strokeWidth="1.6" fill="none" opacity=".6" />
        <circle cx="60" cy="115" r="2.2" fill="#35d69a" opacity=".8" />
      </>
    ),
    head: (
      <>
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M24 66 C20 26 42 10 60 10 C78 10 100 26 96 66 C90 46 78 36 60 36 C42 36 30 46 24 66 Z" fill="#20262E" {...S} />
        <path d="M34 50 C36 32 48 26 60 26 C72 26 84 32 86 50 C80 40 72 36 60 36 C48 36 40 40 34 50 Z" fill="#12161B" />
      </>
    ),
    front: (
      <>
        <rect x="39" y="47" width="42" height="12" rx="5.5" fill="#0F1A16" stroke="#35d69a" strokeWidth="2" />
        <path d="M39 53 H34 M81 53 H86" stroke="#35d69a" strokeWidth="2" />
        <rect x="45" y="51.5" width="9" height="3.2" rx="1.6" fill="#35d69a" />
        <rect x="66" y="51.5" width="9" height="3.2" rx="1.6" fill="#35d69a" />
        <rect x="51" y="50" width="3" height="1.4" rx=".7" fill="#B9FFE8" opacity=".8" />
        <rect x="72" y="50" width="3" height="1.4" rx=".7" fill="#B9FFE8" opacity=".8" />
        <path d="M44 44 Q50 42 55 44 M65 44 Q70 42 76 44" stroke="#3A444F" strokeWidth="2" fill="none" strokeLinecap="round" />
      </>
    ),
  };
}

function diplomat(): Art {
  const skin = '#D9A87C', shade = '#B98A60', wrap = '#E6DCC3', wrapShade = '#D2C5A6';
  return {
    brow: '#3A2A1C',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M20 140 C20 110 38 97 60 97 C82 97 100 110 100 140 Z" fill="#2a9d8f" {...S} />
        <path d="M28 100 Q44 114 60 114 Q76 114 92 100 L94 116 Q60 130 26 116 Z" fill={wrap} {...S} strokeWidth="1.8" />
        <path d="M46 118 Q60 128 74 118" stroke="#F5C451" strokeWidth="2.4" fill="none" />
        <circle cx="60" cy="126" r="3" fill="#F5C451" {...S} strokeWidth="1.2" />
        <path d="M26 132 Q40 126 54 134 M66 134 Q80 126 94 132" stroke="#1D7A70" strokeWidth="2" fill="none" opacity=".7" />
      </>
    ),
    head: (
      <>
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path
          fillRule="evenodd"
          d="M26 58 C22 26 42 12 60 12 C80 12 98 28 94 58 C94 82 86 98 76 104 L44 104 C34 98 26 82 26 58 Z M39 52 C39 37 48 31 60 31 C72 31 81 37 81 52 C81 69 74 82 60 82 C46 82 39 69 39 52 Z"
          fill={wrap} {...S}
        />
        <path d="M35 88 Q60 98 85 88" stroke={wrapShade} strokeWidth="2.4" fill="none" />
        <circle cx="43" cy="63" r="3" fill="#E58C8C" opacity=".35" />
        <circle cx="77" cy="63" r="3" fill="#E58C8C" opacity=".35" />
      </>
    ),
    front: (
      <>
        <path d="M80 36 L84 41 L80 46 L76 41 Z" fill="#F5C451" {...S} strokeWidth="1.4" />
        <path d="M84 49 Q88 55 84 62" stroke="#F5C451" strokeWidth="1.6" fill="none" />
        <circle cx="84" cy="64" r="2.4" fill="#F5C451" {...S} strokeWidth="1" />
        <path d="M36 86 Q60 96 84 86" stroke={wrapShade} strokeWidth="1.6" fill="none" />
      </>
    ),
  };
}

function artist(): Art {
  const skin = '#E3B490', shade = '#C19772', hair = '#2B211C';
  return {
    brow: '#2B211C',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M20 140 C20 108 38 95 60 95 C82 95 100 108 100 140 Z" fill="#23262E" {...S} />
        <path d="M46 96 L60 122 L38 128 Z" fill="#32363F" {...S} strokeWidth="1.8" />
        <path d="M74 96 L60 122 L82 128 Z" fill="#32363F" {...S} strokeWidth="1.8" />
        <path d="M48 95 L60 118 L72 95 Z" fill="#F0E6D2" {...S} strokeWidth="1.8" />
        <path d="M52 101 H68 M54 106 H66 M56 111 H64" stroke="#23262E" strokeWidth="2.6" />
        <path d="M42 92 Q60 102 78 92 L78 101 Q60 111 42 101 Z" fill="#B3261E" {...S} strokeWidth="1.8" />
        <path d="M66 102 L76 126 L65 128 L60 104 Z" fill="#B3261E" {...S} strokeWidth="1.8" />
        <circle cx="44" cy="124" r="3" fill="#629BFF" opacity=".8" /><circle cx="82" cy="132" r="3" fill="#F5C451" opacity=".85" />
      </>
    ),
    head: (
      <>
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M36 46 C38 33 48 27 62 28 C76 29 84 37 84 47 C78 39 70 37 60 37 C48 37 42 41 36 46 Z" fill={hair} {...S} />
        <path d="M56 77 Q60 85 64 77 Q60 79.5 56 77 Z" fill={hair} {...S} strokeWidth="1.2" />
        <path d="M50 82 Q60 88 70 82" stroke="#B3261E" strokeWidth="1.4" fill="none" opacity=".6" />
      </>
    ),
    front: (
      <>
        <path d="M31 36 C24 20 42 7 64 8 C86 9 99 23 92 38 C84 28 70 25 58 28 C48 30 39 34 31 36 Z" fill="#B3261E" {...S} />
        <path d="M62 8 Q64 3 68 4" stroke="#B3261E" strokeWidth="3.4" fill="none" strokeLinecap="round" />
        <path d="M40 22 Q52 14 66 15" stroke="#D14A42" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <path d="M52 67.5 Q56 65.5 60 67 Q64 65.5 68 67.5" stroke={hair} strokeWidth="2" fill="none" strokeLinecap="round" />
      </>
    ),
  };
}

function explorer(): Art {
  const skin = '#C9986F', shade = '#A87B55', hair = '#3A2A1C';
  return {
    brow: '#3A2A1C',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M18 140 C18 108 36 94 60 94 C84 94 102 108 102 140 Z" fill="#7a6a45" {...S} />
        <path d="M46 95 L56 106 L44 114 Z" fill="#93815a" {...S} strokeWidth="1.8" />
        <path d="M74 95 L64 106 L76 114 Z" fill="#93815a" {...S} strokeWidth="1.8" />
        <rect x="32" y="112" width="16" height="15" rx="2" fill="#6B5C3A" {...S} strokeWidth="1.6" />
        <rect x="72" y="112" width="16" height="15" rx="2" fill="#6B5C3A" {...S} strokeWidth="1.6" />
        <path d="M32 116 H48 M72 116 H88" stroke={OL} strokeWidth="1.6" />
        <circle cx="40" cy="118" r="1.6" fill="#F5C451" /><circle cx="80" cy="118" r="1.6" fill="#F5C451" />
        <path d="M42 93 Q60 104 78 93 L73 109 L60 102 L47 109 Z" fill="#C0392B" {...S} strokeWidth="1.8" />
        <circle cx="60" cy="136" r="2" fill="#F5C451" />
      </>
    ),
    head: (
      <>
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <rect x="34" y="36" width="6" height="14" rx="2" fill={hair} stroke={OL} strokeWidth="1.4" />
        <rect x="80" y="36" width="6" height="14" rx="2" fill={hair} stroke={OL} strokeWidth="1.4" />
        <path d="M40 68 Q46 76 54 79 M80 66 Q76 74 70 78" stroke="#8A6A4A" strokeWidth="3.4" fill="none" opacity=".5" strokeLinecap="round" />
      </>
    ),
    front: (
      <>
        <ellipse cx="60" cy="30" rx="40" ry="9" fill="#8a7a52" {...S} />
        <path d="M40 30 C40 14 48 8 60 8 C72 8 80 14 80 30 Z" fill="#9b8a5f" {...S} />
        <path d="M40.5 24 L79.5 24 L80 30 L40 30 Z" fill="#4A3A2A" />
        <path d="M49 11 Q60 17 71 11" stroke="#6E6040" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <path d="M77 60 L83 67" stroke="#8A5A3A" strokeWidth="2" strokeLinecap="round" />
      </>
    ),
  };
}

function negotiator(): Art {
  const skin = '#8A5A3A', shade = '#6E4429', hair = '#2B1B14';
  return {
    brow: '#1E120D',
    body: (
      <>
        <rect x="53" y="76" width="14" height="16" rx="5" fill={shade} {...S} strokeWidth={2} />
        <path d="M20 140 C20 108 38 95 60 95 C82 95 100 108 100 140 Z" fill="#3a3d46" {...S} />
        <path d="M46 95 L60 120 L38 127 Z" fill="#4A4E59" {...S} strokeWidth="1.8" />
        <path d="M74 95 L60 120 L82 127 Z" fill="#4A4E59" {...S} strokeWidth="1.8" />
        <path d="M48 94 L60 120 L72 94 Z" fill="#F5C451" {...S} strokeWidth="1.8" />
        <path d="M60 104 L63 108 L60 112 L57 108 Z" fill="#A97522" {...S} strokeWidth="1.2" />
        <path d="M76 114 L85 116 L83 120 L76 119 Z" fill="#F5C451" />
        <circle cx="60" cy="130" r="2" fill="#F5C451" />
        <path d="M24 136 L96 136" stroke="#24272E" strokeWidth="2.6" />
      </>
    ),
    head: (
      <>
        <circle cx="60" cy="10" r="8.5" fill={hair} {...S} />
        <path d="M49 9 L71 12" stroke="#F5C451" strokeWidth="2.6" strokeLinecap="round" />
        <ellipse cx="34" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="86" cy="57" rx="5" ry="7" fill={skin} {...S} strokeWidth={2} />
        <ellipse cx="60" cy="52" rx="25.5" ry="28" fill={skin} {...S} />
        <path d="M33 48 C30 25 44 14 60 15 C78 14 90 26 87 48 C82 38 74 34 66 32 C58 36 44 38 33 48 Z" fill={hair} {...S} />
        <circle cx="44" cy="63" r="2.6" fill="#C4576A" opacity=".3" />
        <circle cx="76" cy="63" r="2.6" fill="#C4576A" opacity=".3" />
      </>
    ),
    front: (
      <>
        <circle cx="34" cy="66" r="5" fill="none" stroke="#F5C451" strokeWidth="2.4" />
        <circle cx="86" cy="66" r="5" fill="none" stroke="#F5C451" strokeWidth="2.4" />
      </>
    ),
  };
}

const ART: ((expr: Expr) => Art)[] = [
  executive, magician, detective, royal, strategist, scientist, agent, gambler,
  pilot, inventor, aristocrat, hacker, diplomat, artist, explorer, negotiator,
];

export interface CharacterProps {
  id: number;
  mood?: CharMood;
  talking?: boolean;
  className?: string;
  style?: CSSProperties;
  title?: string;
}

export function Character({ id, mood = 'idle', talking, className, style, title }: CharacterProps) {
  const idx = ((id % 16) + 16) % 16;
  const expr: Expr = mood === 'idle' && talking ? 'talk' : mood;
  const art = ART[idx](expr);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 120 140"
      className={cx('ch', `ch-${expr}`, talking && 'ch-talking', className)}
      style={style}
      role="img"
      aria-label={title || `Character ${idx + 1}`}
    >
      {title ? <title>{title}</title> : null}
      <g className="ch-inner">
        {art.behind}
        <g className="ch-body">{art.body}</g>
        <g className="ch-head">
          {art.head}
          <Face expr={expr} brow={art.brow} />
          {art.front}
        </g>
      </g>
    </svg>
  );
}
