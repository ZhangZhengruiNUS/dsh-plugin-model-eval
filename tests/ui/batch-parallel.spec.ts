import {expect,test} from '@playwright/test';

test('a running batch exposes its model limit and shows active slots draining',async({page})=>{
  await page.goto('/?runControls');
  await page.getByRole('button',{name:'评测任务',exact:true}).click();
  const parallel=page.getByRole('group',{name:'同时运行的模型配置数'});
  const value=parallel.locator('output');
  const decrease=parallel.getByRole('button',{name:'减少同时运行的模型配置数'});
  const increase=parallel.getByRole('button',{name:'增加同时运行的模型配置数'});
  await expect(value).toHaveText('1个');
  await expect(decrease).toBeDisabled();
  await increase.click();
  await expect(value).toHaveText('2个');
  await expect(page.getByText('当前运行 2 个。调低时不打断已开始的题。')).toHaveCount(0);
  await decrease.click();
  await expect(value).toHaveText('1个');
  await expect(page.getByText('当前运行 2 个，正在降至 1 个；已开始的题会跑完。')).toBeVisible();
});

test('new runs use the same bounded stepper and preserve the all-configurations choice',async({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'新建评测',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'新建评测'});
  await expect(dialog.getByRole('group',{name:'同时运行的模型配置数'})).toHaveCount(0);
  await dialog.getByRole('button',{name:'添加配置',exact:true}).click();
  const parallel=dialog.getByRole('group',{name:'同时运行的模型配置数'});
  const value=parallel.locator('output');
  const decrease=parallel.getByRole('button',{name:'减少同时运行的模型配置数'});
  const increase=parallel.getByRole('button',{name:'增加同时运行的模型配置数'});
  await expect(value).toHaveText('2个');
  await expect(increase).toBeDisabled();
  await decrease.click();
  await expect(value).toHaveText('1个');
  await expect(decrease).toBeDisabled();
  await increase.click();
  await expect(value).toHaveText('2个');
  await dialog.getByRole('button',{name:'添加配置',exact:true}).click();
  await expect(value).toHaveText('3个');
  await decrease.click();
  await expect(value).toHaveText('2个');
  await increase.click();
  await expect(value).toHaveText('3个');
});
