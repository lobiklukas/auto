-- lazy.nvim project spec. LazyVim loads it on startup from this repo once you have trusted it.
-- Plain Neovim reads `.nvim.lua` instead.

local root = vim.fs.dirname(vim.fs.find(".lazy.lua", { upward = true, path = vim.uv.cwd() })[1])

return {
  {
    "neovim/nvim-lspconfig",
    opts = function(_, opts)
      opts.servers = opts.servers or {}
      for _, server in ipairs({ "tsc", "tsgo", "ts_ls", "tsserver", "vtsls" }) do
        opts.servers[server] = { enabled = false }
      end
      opts.servers.tsrs = {
        mason = false,
        cmd = { vim.fs.joinpath(root, "node_modules/.bin/tsrs"), "--lsp", "--stdio" },
        filetypes = { "javascript", "javascriptreact", "typescript", "typescriptreact" },
        root_dir = function(bufnr, on_dir)
          local path = vim.api.nvim_buf_get_name(bufnr)
          if path == root or vim.startswith(path, root .. "/") then
            on_dir(root)
          end
        end,
      }
    end,
  },
}
