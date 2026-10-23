import type { Locale } from '../domain';
import type { TranslationRow } from './ui';

const gpBase:TranslationRow=[
  'Paramètres natifs bruts du GP-150. Export exige un PRST donneur contenant ce modèle. Valeurs non converties en unités des pédales physiques.',
  'Raw native GP-150 parameters. Export requires a donor PRST containing this model. Values are not converted to physical pedal units.',
  'GP-150 原生原始参数。导出需要包含此模型的供体 PRST。数值未转换为实体踏板单位。',
  'GP-150 の生のネイティブパラメーター。書き出しにはこのモデルを含む提供元 PRST が必要です。実機ペダルの単位には変換されていません。',
  'Parámetros nativos sin procesar del GP-150. La exportación requiere un PRST donante con este modelo. Los valores no se convierten a unidades de pedales físicos.',
  'Parâmetros nativos brutos do GP-150. A exportação exige um PRST doador com este modelo. Os valores não são convertidos para unidades de pedais físicos.',
  'Native GP-150-Rohparameter. Der Export benötigt ein Spender-PRST mit diesem Modell. Werte werden nicht in Einheiten physischer Pedale umgerechnet.',
];
const gpOrigin:TranslationRow=[
  'Référence fabricant : {origin}. ', 'Manufacturer reference: {origin}. ', '制造商参考：{origin}。', 'メーカー参照：{origin}。',
  'Referencia del fabricante: {origin}. ', 'Referência do fabricante: {origin}. ', 'Herstellerreferenz: {origin}. ',
];
const gpQualified:TranslationRow=[
  ' Modèle présent dans une source PRST vérifiée ; seuls les réglages qualifiés de ce record sont proposés.',
  ' Model present in a verified PRST source; only verified settings from this record are offered.',
  '模型存在于已验证的 PRST 源文件中；仅提供此记录中已验证的设置。',
  '確認済み PRST ソースに含まれるモデルです。この記録で検証済みの設定のみを表示します。',
  ' Modelo presente en un PRST de origen verificado; solo se ofrecen los ajustes verificados de este registro.',
  ' Modelo presente num PRST de origem verificado; apenas são apresentados os ajustes verificados deste registo.',
  ' Modell in einer geprüften PRST-Quelle vorhanden; nur geprüfte Einstellungen dieses Datensatzes werden angeboten.',
];
const rows:TranslationRow[]=[gpBase,
  gpBase.map((value,index)=>gpOrigin[index]+value) as unknown as TranslationRow,
  gpBase.map((value,index)=>value+gpQualified[index]) as unknown as TranslationRow,
  gpBase.map((value,index)=>gpOrigin[index]+value+gpQualified[index]) as unknown as TranslationRow,
  [
    'Bloc natif observé sur Core {version}. Valeurs affichées par le fabricant. Placement validé par le moteur embarqué de RigStudio ; état du Core vérifié avant transfert direct.',
    'Native block observed on Core {version}. Manufacturer display values. Placement validated by RigStudio’s embedded engine; Core state checked before direct transfer.',
    '在 Core {version} 上观察到的原生模块。使用制造商显示值。位置由 RigStudio 内置引擎验证；直接传输前检查 Core 状态。',
    'Core {version} で確認したネイティブブロック。メーカー表示値を使用します。配置は RigStudio 内蔵エンジンで検証し、直接転送前に Core の状態を確認します。',
    'Bloque nativo observado en Core {version}. Valores mostrados por el fabricante. Posición validada por el motor integrado de RigStudio; estado del Core comprobado antes de la transferencia directa.',
    'Bloco nativo observado no Core {version}. Valores apresentados pelo fabricante. Posição validada pelo motor integrado do RigStudio; estado do Core verificado antes da transferência direta.',
    'Auf Core {version} beobachteter nativer Block. Anzeigewerte des Herstellers. Platzierung durch RigStudios integrierte Engine geprüft; Core-Zustand vor direkter Übertragung überprüft.',
  ],
  [
    'Contrôles natifs 0.0.12 du preset source. Modèles embarqués, ordre, routage et réglages non qualifiés conservés.',
    'Native 0.0.12 controls from the source preset. Embedded models, order, routing and unverified settings are preserved.',
    '源预设的 0.0.12 原生控件。保留嵌入模型、顺序、路由和未经验证的设置。',
    '元プリセットの 0.0.12 ネイティブ設定。埋め込みモデル、順序、ルーティング、未検証の設定は保持されます。',
    'Controles nativos 0.0.12 del preset de origen. Se conservan los modelos integrados, el orden, el ruteo y los ajustes no verificados.',
    'Controlos nativos 0.0.12 do preset de origem. Os modelos incorporados, a ordem, o encaminhamento e os ajustes não verificados são preservados.',
    'Native Regler der Version 0.0.12 aus dem Quellpreset. Eingebettete Modelle, Reihenfolge, Routing und ungeprüfte Einstellungen bleiben erhalten.',
  ],
  ['brut GP-150','raw GP-150','GP-150 原始值','GP-150 生値','bruto GP-150','bruto GP-150','GP-150-Rohwert'],
];
export const NATIVE_MESSAGES = Object.fromEntries((['fr','en','zh','ja','es','pt','de'] as const).map((locale,index)=>[
  locale,Object.fromEntries(rows.map(row=>[row[0],row[index]])),
])) as Record<Locale,Record<string,string>>;
