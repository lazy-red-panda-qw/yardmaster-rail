import { expect, it } from 'vitest';
import { textureWeight } from '../src/renderer/vehicleMaterials';

const short = {length:11.5,width:3};
const long = {length:21.3,width:2.9};
const mixed = [short,long,long];
it('changes with viewport and car size at the same camera scale',()=>{
  const a = textureWeight(mixed,9,1025,651);
  const b = textureWeight(mixed,9,2208,963);
  expect(a).toBeGreaterThan(b);
  expect(textureWeight([long],8,1300,800)).toBeGreaterThan(textureWeight([short],8,1300,800));
  expect(textureWeight(mixed,9,1025,651)).toBe(textureWeight([...mixed].reverse(),9,1025,651));
});
it('keeps a smooth transition, preserving the full roof at the reported scale',()=>{
  for (const cars of [[short],[long],mixed]) for (const [w,h] of [[900,215],[1025,651],[2208,963],[3840,2160]]) {
    let prev=0;
    for(let i=0;i<=157;i++){
      const value=textureWeight(cars,i/10,w,h);
      expect(value).toBeGreaterThanOrEqual(prev);
      expect(value-prev).toBeLessThan(.09);
      prev=value;
    }
    expect(prev).toBe(1);
    expect(textureWeight(cars,4,w,h)).toBe(0);
  }
});
