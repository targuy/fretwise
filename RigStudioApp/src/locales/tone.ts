import type { Locale } from '../domain';

/** Display text only. TONE3000 parameter keys, enum values and preset bytes stay unchanged. */
const rows:ReadonlyArray<readonly [string,string,string,string,string,string,string]>=[
['Niveau d’entrée','Input level','输入电平','入力レベル','Nivel de entrada','Nível de entrada','Eingangspegel'],
['Niveau de sortie','Output level','输出电平','出力レベル','Nivel de salida','Nível de saída','Ausgangspegel'],
['Balance des chaînes','Chain balance','信号链平衡','チェーン間バランス','Balance entre cadenas','Equilíbrio entre cadeias','Balance der Signalketten'],
['Graves','Bass','低音','低音','Graves','Graves','Bässe'],
['Médiums','Mids','中音','中音','Medios','Médios','Mitten'],
['Aigus','Treble','高音','高音','Agudos','Agudos','Höhen'],
['Égaliseur global actif','Global EQ enabled','启用全局均衡器','全体 EQ を有効化','Ecualizador global activado','Equalizador global ativo','Globaler EQ aktiv'],
['Noise gate actif','Noise gate enabled','启用噪声门','ノイズゲートを有効化','Puerta de ruido activada','Porta de ruído ativa','Noise Gate aktiv'],
['Seuil du gate','Gate threshold','噪声门阈值','ゲートのしきい値','Umbral de la puerta','Limiar da porta','Gate-Schwellenwert'],
['Relâchement du gate','Gate release','噪声门释放时间','ゲートのリリース','Liberación de la puerta','Libertação da porta','Gate-Release'],
['Maintien du gate','Gate hold','噪声门保持时间','ゲートのホールド','Retención de la puerta','Retenção da porta','Gate-Haltezeit'],
['Atténuation du gate','Gate attenuation','噪声门衰减','ゲートの減衰量','Atenuación de la puerta','Atenuação da porta','Gate-Absenkung'],
['Transposition active','Pitch shift enabled','启用移调','ピッチシフトを有効化','Transposición activada','Transposição ativa','Transposition aktiv'],
['Transposition','Pitch shift','移调','ピッチシフト','Transposición','Transposição','Transposition'],
['Transposition par demi-ton','Semitone pitch steps','以半音步进移调','半音単位で移調','Transposición por semitonos','Transposição por semitons','Transposition in Halbtonschritten'],
['Limite de tonalité','Tonality limit','音调上限','トナリティの上限','Límite de tonalidad','Limite de tonalidade','Tonalitätsgrenze'],
['Fenêtre de transposition','Pitch shift window','移调窗口','ピッチシフトのウィンドウ','Ventana de transposición','Janela de transposição','Transpositionsfenster'],
['Élargissement mono actif','Mono widening enabled','启用单声道扩展','モノラル拡幅を有効化','Ampliación mono activada','Alargamento mono ativo','Mono-Verbreiterung aktiv'],
['Décalage Spread','Spread offset','Spread 偏移','Spread オフセット','Desfase Spread','Desfasamento Spread','Spread-Versatz'],
['Modulation Spread','Spread modulation','Spread 调制','Spread モジュレーション','Modulación Spread','Modulação Spread','Spread-Modulation'],
['Modulation Spread active','Spread modulation enabled','启用 Spread 调制','Spread モジュレーションを有効化','Modulación Spread activada','Modulação Spread ativa','Spread-Modulation aktiv'],
['Coupure Spread','Spread crossover','Spread 分频点','Spread クロスオーバー','Frecuencia de cruce Spread','Frequência de cruzamento Spread','Spread-Trennfrequenz'],
['Coupure Spread active','Spread crossover enabled','启用 Spread 分频','Spread クロスオーバーを有効化','Cruce Spread activado','Cruzamento Spread ativo','Spread-Frequenztrennung aktiv'],
['Diffusion Spread active','Spread diffusion enabled','启用 Spread 扩散','Spread 拡散を有効化','Difusión Spread activada','Difusão Spread ativa','Spread-Diffusion aktiv'],
['Alignement stéréo actif','Stereo alignment enabled','启用立体声对齐','ステレオ整列を有効化','Alineación estéreo activada','Alinhamento estéreo ativo','Stereo-Ausrichtung aktiv'],
['Décalage Align','Align offset','Align 偏移','Align オフセット','Desfase Align','Desfasamento Align','Align-Versatz'],
['Modulation Align','Align modulation','Align 调制','Align モジュレーション','Modulación Align','Modulação Align','Align-Modulation'],
['Modulation Align active','Align modulation enabled','启用 Align 调制','Align モジュレーションを有効化','Modulación Align activada','Modulação Align ativa','Align-Modulation aktiv'],
['Coupure Align','Align crossover','Align 分频点','Align クロスオーバー','Frecuencia de cruce Align','Frequência de cruzamento Align','Align-Trennfrequenz'],
['Coupure Align active','Align crossover enabled','启用 Align 分频','Align クロスオーバーを有効化','Cruce Align activado','Cruzamento Align ativo','Align-Frequenztrennung aktiv'],
['Diffusion Align active','Align diffusion enabled','启用 Align 扩散','Align 拡散を有効化','Difusión Align activada','Difusão Align ativa','Align-Diffusion aktiv'],
['Panorama chaîne gauche','Left chain pan','左信号链声像','左チェーンのパン','Panorama de la cadena izquierda','Panorâmica da cadeia esquerda','Panorama der linken Signalkette'],
['Panorama chaîne droite','Right chain pan','右信号链声像','右チェーンのパン','Panorama de la cadena derecha','Panorâmica da cadeia direita','Panorama der rechten Signalkette'],
['Panoramas liés','Linked pan controls','联动声像控制','パンをリンク','Panoramas vinculados','Panorâmicas ligadas','Panoramaregler gekoppelt'],
['Inverser polarité gauche','Invert left polarity','反转左声道极性','左チャンネルの極性を反転','Invertir polaridad izquierda','Inverter polaridade esquerda','Linke Polarität umkehren'],
['Inverser polarité droite','Invert right polarity','反转右声道极性','右チャンネルの極性を反転','Invertir polaridad derecha','Inverter polaridade direita','Rechte Polarität umkehren'],
['Égaliseur du bloc actif','Block EQ enabled','启用模块均衡器','ブロック EQ を有効化','Ecualizador del bloque activado','Equalizador do bloco ativo','Block-EQ aktiv'],
['Égaliseur avant le modèle','EQ before model','均衡器置于模型前','モデルの前に EQ を配置','Ecualizador antes del modelo','Equalizador antes do modelo','EQ vor dem Modell'],
['Bande {p0} · type','Band {p0} · type','频段 {p0} · 类型','バンド {p0} · 種類','Banda {p0} · tipo','Banda {p0} · tipo','Band {p0} · Typ'],
['Bande {p0} · fréquence','Band {p0} · frequency','频段 {p0} · 频率','バンド {p0} · 周波数','Banda {p0} · frecuencia','Banda {p0} · frequência','Band {p0} · Frequenz'],
['Bande {p0} · gain','Band {p0} · gain','频段 {p0} · 增益','バンド {p0} · ゲイン','Banda {p0} · ganancia','Banda {p0} · ganho','Band {p0} · Verstärkung'],
['Bande {p0} · Q','Band {p0} · Q','频段 {p0} · Q','バンド {p0} · Q','Banda {p0} · Q','Banda {p0} · Q','Band {p0} · Q'],
['Gain d’entrée','Input gain','输入增益','入力ゲイン','Ganancia de entrada','Ganho de entrada','Eingangsverstärkung'],
['Gain de sortie','Output gain','输出增益','出力ゲイン','Ganancia de salida','Ganho de saída','Ausgangsverstärkung'],
['Mélange traité','Wet mix','处理信号混合比例','ウェットミックス','Mezcla procesada','Mistura processada','Effektanteil'],
['Normalisation active','Normalization enabled','启用归一化','ノーマライズを有効化','Normalización activada','Normalização ativa','Normalisierung aktiv'],
['Taille NAM','NAM size','NAM 大小','NAM サイズ','Tamaño NAM','Tamanho NAM','NAM-Größe'],
['demi-tons','semitones','半音','半音','semitonos','semitons','Halbtöne'],
['% droite','% right','% 右','% 右','% derecha','% direita','% rechts'],
['Contrôles généraux','General controls','全局控制','全体コントロール','Controles generales','Controlos gerais','Allgemeine Regler'],
['Contrôles TONE3000','TONE3000 controls','TONE3000 控制','TONE3000 コントロール','Controles TONE3000','Controlos TONE3000','TONE3000-Regler'],
['Capture NAM A2','NAM A2 capture','NAM A2 捕获模型','NAM A2 キャプチャー','Captura NAM A2','Captura NAM A2','NAM-A2-Capture'],
['Capture NAM','NAM capture','NAM 捕获模型','NAM キャプチャー','Captura NAM','Captura NAM','NAM-Capture'],
['Réponse impulsionnelle','Impulse response','脉冲响应','インパルス応答','Respuesta a impulsos','Resposta ao impulso','Impulsantwort'],
['TONE3000 Contrôles généraux','TONE3000 general controls','TONE3000 全局控制','TONE3000 全体コントロール','TONE3000 Controles generales','TONE3000 Controlos gerais','TONE3000 Allgemeine Regler'],
['TONE3000 Capture NAM A2','TONE3000 NAM A2 capture','TONE3000 NAM A2 捕获模型','TONE3000 NAM A2 キャプチャー','TONE3000 Captura NAM A2','TONE3000 Captura NAM A2','TONE3000 NAM-A2-Capture'],
['TONE3000 Réponse impulsionnelle','TONE3000 impulse response','TONE3000 脉冲响应','TONE3000 インパルス応答','TONE3000 Respuesta a impulsos','TONE3000 Resposta ao impulso','TONE3000 Impulsantwort'],
['Contrôles généraux TONE3000','TONE3000 general controls','TONE3000 全局控制','TONE3000 全体コントロール','Controles generales TONE3000','Controlos gerais TONE3000','Allgemeine TONE3000-Regler'],
];
const locales:Locale[]=['fr','en','zh','ja','es','pt','de'];
export const TONE_MESSAGES:Record<Locale,Record<string,string>>=Object.fromEntries(locales.map((locale,index)=>{
  const entries=rows.map(row=>[row[0],row[index]]);
  // Explicit six-band labels also support short Q labels outside diagnostic template matching.
  for(const row of rows.filter(item=>item[0].startsWith('Bande {p0}'))) {
    for(let band=1;band<=6;band++)entries.push([row[0].replace('{p0}',String(band)),row[index].replace('{p0}',String(band))]);
  }
  return [locale,Object.fromEntries(entries)];
})) as Record<Locale,Record<string,string>>;
