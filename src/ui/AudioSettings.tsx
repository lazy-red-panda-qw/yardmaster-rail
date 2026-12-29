import { useEffect, useState } from 'react';
import { defaults, type YardAudio, type AudioSettings } from '../audio/yardAudio';
import './audio.css';

const controls = [
  ['master', '总音量', '所有声音'],
  ['trains', '列车', '动力、轮轨与制动'],
  ['equipment', '设备', '转辙、连挂与风管'],
  ['alerts', '调度提示', '发车回执'],
] as const;

export function AudioPanel({ audio }: { audio: YardAudio }) {
  const [settings, setSettings] = useState(audio.settings);
  const [warning, setWarning] = useState(audio.warning);
  useEffect(() => {
    audio.onIssue = setWarning;
    return () => { audio.onIssue = undefined; };
  }, [audio]);
  const change = (patch: Partial<AudioSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    audio.configure(next);
    audio.unlock();
  };
  return (
    <div popover="auto" id="ym-audio" className="ym-audio" aria-label="音频设置"
      onKeyDown={e => e.stopPropagation()}>
      <div className="ym-audio-head">
        <strong>音频设置</strong>
        <button className="ym-btn ym-btn-sm" aria-pressed={settings.muted}
          onClick={() => change({ muted:!settings.muted })}>
          {settings.muted ? '取消静音' : '静音'}
        </button>
      </div>
      {controls.map(([id,title,hint]) => (
        <div className="ym-audio-row" key={id}>
          <label htmlFor={'volume-'+id}>{title}<small>{hint}</small></label>
          <input id={'volume-'+id} aria-label={title} type="range" min={0} max={100} step={1}
            value={settings[id]} aria-valuetext={settings[id]+'%'}
            onChange={e => change({ [id]:e.currentTarget.valueAsNumber })} />
          <output htmlFor={'volume-'+id}>{settings[id]}%</output>
          {id !== 'master' && <button className="ym-btn ym-btn-sm" aria-label={'试听'+title}
            disabled={settings.muted || !settings.master || !settings[id]}
            onClick={() => audio.preview(id)}>试听</button>}
        </div>
      ))}
      <p>拉远镜头，现场声会变轻。调度提示不受距离影响。</p>
      {warning && <p role="alert">{warning}</p>}
      <div className="ym-audio-actions">
        <button className="ym-btn ym-btn-sm" onClick={() => change(defaults)}>恢复默认</button>
        <button className="ym-btn ym-btn-amber ym-btn-sm" popoverTarget="ym-audio" popoverTargetAction="hide">完成</button>
      </div>
    </div>
  );
}
