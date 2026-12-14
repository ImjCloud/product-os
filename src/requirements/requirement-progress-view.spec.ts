import { requirementProgress } from '../../apps/web/lib/requirement-progress';

describe('requirement task progress', () => {
 const task = (status:string) => ({requirementId:'r',visibility:'SHARED',status});
 it('keeps the requirement incomplete at three out of four', () => {
  expect(requirementProgress([task('DONE'),task('DONE'),task('DONE'),task('IN_PROGRESS')]).get('r')).toEqual({total:4,done:3});
 });
 it('shows four out of four when the final linked task is done', () => {
  expect(requirementProgress(Array.from({length:4},()=>task('DONE'))).get('r')).toEqual({total:4,done:4});
 });
 it('does not use unlinked or private work to mark a requirement complete', () => {
  expect(requirementProgress([{...task('DONE'),requirementId:null},{...task('DONE'),visibility:'PRIVATE'}]).has('r')).toBe(false);
 });
});
