// 文案库里区分来源的唯一依据是 ID 前缀：编辑、导出、再导入都会保留 ID。
export const WORKBENCH_PREFIX='workbench_';
export const isWorkbenchRow=row=>typeof row?.id==='string'&&row.id.startsWith(WORKBENCH_PREFIX);
export const originLabel=row=>isWorkbenchRow(row)?'工作台':'文案库';
