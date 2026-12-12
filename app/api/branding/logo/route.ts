import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI, Type } from '@google/genai';
import { verifyBearerAuth } from '@/lib/server-auth';
import { BLUEPRINT_LIMITS } from '@/lib/types';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sanitizeGeneratedSvg(rawSvg: string): string | null {
  const startIdx = rawSvg.indexOf('<svg');
  const endIdx = rawSvg.lastIndexOf('</svg>');
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return null;
  }

  let svg = rawSvg.slice(startIdx, endIdx + '</svg>'.length).trim();

  // Strip unsafe active elements or event attributes
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*(?:"https?:[^"]*"|'https?:[^']*')/gi, '');

  if (!/xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(svg)) {
    svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  if (!/viewBox\s*=/i.test(svg)) {
    svg = svg.replace('<svg', '<svg viewBox="0 0 64 64"');
  }

  return svg;
}

export async function POST(req: NextRequest) {
  const user = await verifyBearerAuth(req);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const ai = getGeminiClient();
  if (!ai) {
    return NextResponse.json(
      { error: 'AI logo generation requires GEMINI_API_KEY in server configuration.' },
      { status: 503 }
    );
  }

  let body: {
    brandName?: unknown;
    prompt?: unknown;
    accentColor?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  const brandName =
    typeof body.brandName === 'string' && body.brandName.trim()
      ? body.brandName.trim().slice(0, 100)
      : 'Service Status';
  const stylePrompt =
    typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 200) : '';
  const accentColor =
    typeof body.accentColor === 'string' && BLUEPRINT_LIMITS.HEX_COLOR_REGEX.test(body.accentColor.trim())
      ? body.accentColor.trim().toUpperCase()
      : '#0F172A';

  const contents = [
    `Create a clean, modern, minimalist geometric SVG brand logo mark for "${brandName}".`,
    stylePrompt
      ? `Style direction from user: ${stylePrompt}.`
      : 'Style direction: crisp infrastructure/reliability emblem with bold balanced geometry.',
    `Primary brand accent color: ${accentColor}. Use ${accentColor} together with crisp neutral tones (#FFFFFF or #0F172A where needed) so it stays sharp on both light and dark status page headers.`,
    'Rules: return strictly valid static SVG with viewBox="0 0 64 64" width="64" height="64" xmlns="http://www.w3.org/2000/svg". Keep it to 3-7 clean geometric shapes (<rect>, <circle>, <path>, <polygon>). Do NOT include <script>, foreignObject, external URLs, or <text>.',
  ].join('\n');

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents,
      config: {
        systemInstruction:
          'You are a senior brand identity designer specializing in crisp 64x64 geometric SVG app icons and status page marks.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            svg: {
              type: Type.STRING,
              description: 'Complete valid <svg viewBox="0 0 64 64">...</svg> markup.',
            },
            rationale: {
              type: Type.STRING,
              description: 'Brief 1-sentence note describing the geometric mark.',
            },
          },
          required: ['svg', 'rationale'],
        },
      },
    });

    const rawText = (response.text ?? '{}').trim();
    const parsed = JSON.parse(rawText) as { svg?: string; rationale?: string };
    const cleanSvg = typeof parsed.svg === 'string' ? sanitizeGeneratedSvg(parsed.svg) : null;

    if (!cleanSvg) {
      return NextResponse.json(
        { error: 'Model returned invalid SVG markup. Please try another prompt.' },
        { status: 502 }
      );
    }

    const base64 = Buffer.from(cleanSvg, 'utf8').toString('base64');
    const logoUrl = `data:image/svg+xml;base64,${base64}`;
    if (logoUrl.length > BLUEPRINT_LIMITS.MAX_LOGO_URL_LEN) {
      return NextResponse.json(
        { error: 'Generated logo exceeded size limit. Please try a simpler prompt.' },
        { status: 502 }
      );
    }

    return NextResponse.json({
      logoUrl,
      rationale: typeof parsed.rationale === 'string' ? parsed.rationale.slice(0, 200) : '',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Logo generation failed';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
