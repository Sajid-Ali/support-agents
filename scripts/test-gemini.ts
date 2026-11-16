import { GoogleGenAI } from '@google/genai';

const apiKey = process.env.ENV_GEMINI_API_KEY;

if (!apiKey) {
  throw new Error('ENV_GEMINI_API_KEY is missing from .env');
}

const ai = new GoogleGenAI({ apiKey });

async function main() {
  console.log('Testing Gemini API...');

  const response = await ai.models.generateContent({
    model: 'gemini-3.8-flash',
    contents: 'Reply with exactly: Hello',
  });

  console.log('Gemini response:', response.text);
}

main().catch((error: unknown) => {
  console.error('Gemini test failed:', error);
  process.exitCode = 1;
});
