/**
 * Sorteia 1 dos jogos listados em memoria-do-projeto.json (campo "jogos"),
 * não repete o "ultimo_jogo_sorteado", grava o novo sorteio na memória e imprime:
 *   Jogo sorteado: NOME
 *
 * Uso: npm run sortear
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escolher_jogo_aleatorio } from '../src/lib/skydive';

interface ProjectMemory {
  jogos: string[];
  ultimo_jogo_sorteado: string;
  ultimas_modificacoes: string[];
  [key: string]: unknown;
}

const MAX_HISTORICO = 50;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const memoriaPath = resolve(root, 'memoria-do-projeto.json');

const memoria = JSON.parse(readFileSync(memoriaPath, 'utf8')) as ProjectMemory;

if (!Array.isArray(memoria.jogos) || memoria.jogos.length === 0) {
  throw new Error('memoria-do-projeto.json: o campo "jogos" precisa ser uma lista com os 3 jogos.');
}

const escolhido = escolher_jogo_aleatorio(memoria.jogos, memoria.ultimo_jogo_sorteado || null);
const hoje = new Date().toISOString().slice(0, 10);

memoria.ultimo_jogo_sorteado = escolhido;
memoria.ultimas_modificacoes = [
  ...memoria.ultimas_modificacoes,
  `${hoje}: sorteio via npm run sortear -> ${escolhido}`,
].slice(-MAX_HISTORICO);

writeFileSync(memoriaPath, `${JSON.stringify(memoria, null, 2)}\n`);

console.log(`Jogo sorteado: ${escolhido}`);
