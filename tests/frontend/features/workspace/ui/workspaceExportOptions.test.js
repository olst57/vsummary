import {describe,test,expect} from 'vitest';
import {buildWorkspaceToolExportActions} from '@workspace/workspace/ui/workspaceToolExports';

describe('host export options',()=>{
 test('restricts Cloud overview exports while keeping default Local exports',()=>{
  const input={toolId:'overview',activeSeries:{id:'series'},selectedVideo:{id:'video',hasTranscript:true},
   tools:{overview:{generated:true}},summary:{chapters:[{image_url:'/api/image'}]}};
  expect(buildWorkspaceToolExportActions(input)).toHaveLength(5);
  const selected=buildWorkspaceToolExportActions({...input,allowedExports:{overview:['mixed.md','summary-with-screenshots.zip']},resourceUrl:path=>'https://host.example'+path});
  expect(selected.map(item=>item.href)).toEqual(['https://host.example/api/videos/series/video/exports/summary-with-screenshots.zip','https://host.example/api/videos/series/video/exports/mixed.md']);
 });

 test('disables video and series mindmap exports until a mindmap has been generated',()=>{
  const videoNotGenerated=buildWorkspaceToolExportActions({
   toolId:'mindmap',
   activeSeries:{id:'s1'},
   selectedVideo:{id:'v1'},
   tools:{mindmap:{available:true,generated:false}},
  });
  expect(videoNotGenerated).toHaveLength(2);
  expect(videoNotGenerated.every(item=>item.enabled===false&&item.disabledReason==='导图生成后才能导出')).toBe(true);

  const videoGenerated=buildWorkspaceToolExportActions({
   toolId:'mindmap',
   activeSeries:{id:'s1'},
   selectedVideo:{id:'v1'},
   tools:{mindmap:{available:true,generated:true}},
  });
  expect(videoGenerated.every(item=>item.enabled===true)).toBe(true);

  const seriesNotGenerated=buildWorkspaceToolExportActions({
   toolId:'series-mindmap',
   activeSeries:{id:'s1'},
   seriesMindmap:null,
  });
  expect(seriesNotGenerated).toHaveLength(2);
  expect(seriesNotGenerated.every(item=>item.enabled===false&&item.disabledReason==='导图生成后才能导出')).toBe(true);

  const seriesGenerated=buildWorkspaceToolExportActions({
   toolId:'series-mindmap',
   activeSeries:{id:'s1'},
   seriesMindmap:{id:'root',title:'Series',children:[]},
  });
  expect(seriesGenerated.every(item=>item.enabled===true)).toBe(true);
 });
});
