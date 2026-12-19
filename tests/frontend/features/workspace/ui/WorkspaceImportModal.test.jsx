import { WorkspaceImportModal } from "@src/local-features/workspace/ui/WorkspaceImportModal";
import { render } from "@src/testing/renderWorkspace";
import { act, fireEvent, render as renderRaw, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";

describe("WorkspaceImportModal", () => {
  it("does not import multiple files until selection is confirmed and imports only checked paths", async () => {
    const paths=['C:\\videos\\one.mp4','C:\\videos\\two.mp4'];
    const select=vi.fn().mockResolvedValue({sourcePaths:paths,hardlinkAvailable:true});
    const commit=vi.fn().mockResolvedValue({title:'Selected',videos:[{}]});
    render(<WorkspaceImportModal onClose={vi.fn()} onSelectLocalMedia={select} onImportLocalSeries={commit}/>);
    fireEvent.change(screen.getByPlaceholderText('例如：Agent Frameworks'),{target:{value:'Selected'}});
    fireEvent.click(screen.getByRole('button',{name:/未选择文件/}));
    await screen.findByText('已选择 2 个文件');
    fireEvent.click(screen.getByRole('button',{name:'导入',exact:true}));
    await screen.findByRole('dialog',{name:'确认导入'});
    expect(commit).not.toHaveBeenCalled();
    expect(screen.getAllByRole('checkbox').every(item=>item.getAttribute('aria-checked')==='true')).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'全不选'}));
    expect(screen.getByRole('button',{name:'导入所选视频'})).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox',{name:'two.mp4'}));
    fireEvent.change(screen.getByRole('textbox',{name:'搜索待导入视频'}),{target:{value:'two'}});
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'导入所选视频'}));
    await waitFor(()=>expect(commit).toHaveBeenCalledWith('Selected',[paths[1]],'hardlink'));
  });
  it("defaults to an external reference for media outside the Blob storage disk", async () => {
    const onSelectLocalMedia = vi.fn().mockResolvedValue({
      sourcePaths: ["\\\\nas\\videos\\lesson.mp4"],
      hardlinkAvailable: false,
    });
    const onImportLocalSeries = vi.fn().mockResolvedValue({ title: "课程", videos: [{}] });
    render(
      <WorkspaceImportModal
        onClose={vi.fn()}
        onSelectLocalMedia={onSelectLocalMedia}
        onImportLocalSeries={onImportLocalSeries}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText("例如：Agent Frameworks"), {
      target: { value: "课程" },
    });
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));

    await screen.findByText("lesson.mp4");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "导入" })));

    await waitFor(() => expect(onImportLocalSeries).toHaveBeenCalledWith("课程", ["\\\\nas\\videos\\lesson.mp4"], "external_reference"));
  });

  it("defaults to a hard link for media on the workspace disk", async () => {
    const onSelectLocalMedia = vi.fn().mockResolvedValue({
      sourcePaths: ["C:\\videos\\lesson.mp4"],
      hardlinkAvailable: true,
    });
    const onImportLocalSeries = vi.fn().mockResolvedValue({ title: "课程", videos: [{}] });
    render(
      <WorkspaceImportModal
        onClose={vi.fn()}
        onSelectLocalMedia={onSelectLocalMedia}
        onImportLocalSeries={onImportLocalSeries}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText("例如：Agent Frameworks"), {
      target: { value: "课程" },
    });
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));

    await screen.findByText("lesson.mp4");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "导入" })));

    await waitFor(() => expect(onImportLocalSeries).toHaveBeenCalledWith("课程", ["C:\\videos\\lesson.mp4"], "hardlink"));
  });

  it("encodes the preview token when cancelling a linked series preview", async () => {
    const token = "tok/en+1 2";
    const fetchJson = vi
      .fn()
      .mockResolvedValueOnce({
        token,
        items: [
          { id: "v1", title: "第一集" },
          { id: "v2", title: "第二集" },
        ],
      })
      .mockResolvedValueOnce({ ok: true });
    const host = {
      api: { fetchJson, dispose: vi.fn(), resourceUrl: (path) => path },
      storage: window.localStorage,
    };
    const onResolveSeries = vi.fn();
    renderRaw(
      <WorkspaceProvider host={host}>
        <WorkspaceImportModal onClose={vi.fn()} onResolveSeries={onResolveSeries} />
      </WorkspaceProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /外部来源/ }));
    fireEvent.change(screen.getByPlaceholderText("https://www.bilibili.com/video/BV... 或合集链接"), {
      target: { value: "https://www.bilibili.com/video/BV1test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "解析" }));

    const selectionDialog = await screen.findByRole("dialog", { name: "确认导入" });
    fireEvent.click(within(selectionDialog).getByRole("button", { name: "取消" }));

    await waitFor(() => {
      expect(fetchJson).toHaveBeenLastCalledWith(
        `/api/import/previews/${encodeURIComponent(token)}`,
        { method: "DELETE" },
      );
    });
    expect(onResolveSeries).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "解析" })).toBeEnabled());
  });

  it("cleans up a preview created after unmount without updating state", async () => {
    let resolvePreview;
    const fetchJson = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePreview = resolve;
          }),
      )
      .mockResolvedValueOnce({ ok: true });
    const host = {
      api: { fetchJson, dispose: vi.fn(), resourceUrl: (path) => path },
      storage: window.localStorage,
    };
    const onResolveSeries = vi.fn();
    const view = renderRaw(
      <WorkspaceProvider host={host}>
        <WorkspaceImportModal onClose={vi.fn()} onResolveSeries={onResolveSeries} />
      </WorkspaceProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /外部来源/ }));
    fireEvent.change(screen.getByPlaceholderText("https://www.bilibili.com/video/BV... 或合集链接"), {
      target: { value: "https://www.bilibili.com/video/BV1test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "解析" }));
    expect(fetchJson).toHaveBeenCalledTimes(1);

    view.unmount();
    await act(async () => {
      resolvePreview({
        token: "preview/token",
        items: [
          { id: "v1", title: "第一集" },
          { id: "v2", title: "第二集" },
        ],
      });
      for (let index = 0; index < 6; index += 1) {
        await Promise.resolve();
      }
    });

    expect(fetchJson).toHaveBeenLastCalledWith("/api/import/previews/preview%2Ftoken", {
      method: "DELETE",
    });
    expect(onResolveSeries).not.toHaveBeenCalled();
  });
});
