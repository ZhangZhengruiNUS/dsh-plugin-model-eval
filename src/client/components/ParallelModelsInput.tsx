import * as React from 'react';
import {Button} from '../primitives/primitives.tsx';

export function ParallelModelsField({label='同时运行的模型配置数',value,max,disabled=false,onChange,className,describedBy}: {
  label?:string;
  value:number;
  max:number;
  disabled?:boolean;
  onChange(value:number):void;
  className?:string;
  describedBy?:string;
}) {
  const labelId=React.useId();
  function change(next:number) {
    if(!disabled&&next>=1&&next<=max&&next!==value)onChange(next);
  }
  return <div className={['dsh-field','me-parallel-models-field',className].filter(Boolean).join(' ')}>
    <span id={labelId} className="dsh-field-label">{label}</span>
    <div className="me-parallel-models-control" role="group" aria-labelledby={labelId} aria-describedby={describedBy}
      aria-disabled={disabled||undefined}>
      <Button variant="quiet" aria-label={'减少'+label} disabled={disabled||value<=1} onClick={()=>change(value-1)}>
        <span aria-hidden="true">−</span>
      </Button>
      <output aria-live="polite" aria-atomic="true"><strong>{value}</strong><span>个</span></output>
      <Button variant="quiet" aria-label={'增加'+label} disabled={disabled||value>=max} onClick={()=>change(value+1)}>
        <span aria-hidden="true">+</span>
      </Button>
    </div>
  </div>;
}
