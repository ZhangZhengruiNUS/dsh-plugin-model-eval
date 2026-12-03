import {expect,test} from '@playwright/test';

test('effort options follow the selected model and clear on model switch',async({page})=>{
  await page.setViewportSize({width:520,height:900});
  await page.goto('/?reasoningPicker');
  await page.getByRole('button',{name:'新建评测',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'新建评测'});
  const model=dialog.getByRole('combobox',{name:'选择模型'});
  const effort=dialog.getByRole('combobox',{name:'推理强度'});
  const summary=dialog.locator('summary').filter({hasText:'生成参数'});
  async function chooseModel(name:string){
    await model.click();
    await dialog.getByRole('option',{name,exact:false}).click();
    await expect(summary).toHaveText('生成参数沿用宿主设置');
    await summary.click();
  }
  await chooseModel('Atlas-32B-Instruct');
  await expect(effort).toHaveText('沿用宿主默认值（快速）');
  await effort.press('Enter');
  await expect(dialog.getByRole('option')).toHaveText(['沿用宿主默认值（快速）','快速','深入推理']);
  await effort.press('End');
  await effort.press('Enter');
  await expect(effort).toHaveText('深入推理');
  await expect(summary).toContainText('已调整 1 项');
  await effort.click();
  await dialog.getByRole('option',{name:'沿用宿主默认值（快速）',exact:true}).click();
  await expect(summary).toContainText('沿用宿主设置');
  await effort.click();
  await dialog.getByRole('option',{name:'深入推理',exact:true}).click();
  await chooseModel('Orion-14B-Reasoning-Long-Deployment-Name');
  await expect(effort).toHaveText('沿用宿主默认值');
  await effort.click();
  await expect(dialog.getByRole('option')).toHaveText(['沿用宿主默认值','均衡']);
  await effort.press('Escape');
  await expect(dialog).toBeVisible();
  await chooseModel('Nebula-7B');
  await expect(effort).toHaveCount(0);
  await expect(dialog.getByRole('spinbutton',{name:'最大输出 Token'})).toBeVisible();
});

test('batch-picked models submit the advertised effort ID, not its display name',async({page})=>{
  await page.goto('/?reasoningPicker');
  await page.getByRole('button',{name:'新建评测',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'新建评测'});
  await dialog.getByRole('button',{name:'批量选模型'}).click();
  const picker=page.getByRole('dialog',{name:'批量选模型'});
  await picker.getByRole('checkbox',{name:/Atlas-32B-Instruct/}).check();
  await picker.getByRole('checkbox',{name:/Nebula-7B/}).check();
  await picker.getByRole('button',{name:/添加/}).click();
  await expect(picker).toHaveCount(0);
  const summaries=dialog.locator('summary').filter({hasText:'生成参数'});
  await expect(summaries).toHaveCount(2);
  for(const summary of await summaries.all())await summary.click();
  const effort=dialog.getByRole('combobox',{name:'推理强度'});
  await expect(effort).toHaveCount(1);
  await effort.click();
  await dialog.getByRole('option',{name:'深入推理',exact:true}).click();
  await dialog.getByRole('button',{name:'开始评测',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  const requests=await page.evaluate(()=> (window as Window & {fixtureRequests?:{action:string;payload:unknown}[]}).fixtureRequests);
  expect(requests?.filter(({action})=>action==='snapshot').map(({payload})=>payload)).toEqual([
    {providerId:'local-lab',modelId:'Atlas-32B-Instruct'},
    {providerId:'local-lab',modelId:'Nebula-7B'},
    {providerId:'local-lab',modelId:'Atlas-32B-Instruct',deployment:'',overrides:{reasoningEffort:{state:'known',value:'custom-depth',source:'override'}}},
  ]);
  expect(requests?.some(({action})=>action==='createBatch')).toBe(true);
});
