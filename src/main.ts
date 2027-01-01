import * as core from '@actions/core'
import * as github from '@actions/github'
import {inspect} from 'util'

/* eslint-disable  @typescript-eslint/no-explicit-any */
// Octokit gives no message when it can't connect to any of a host's addresses.
// The reason for each address is in the AggregateError that caused the failure.
function isBlankConnectionError(
  error: any
): error is {request: {url: string}; cause?: any} {
  return error?.message === '' && !!error.request && !error.response
}

function getErrorMessage(error: unknown): string {
  if (isBlankConnectionError(error)) {
    const reasons = error.cause?.cause?.errors?.map(e => e.message).join(', ')
    const message = `Failed to connect to ${error.request.url}`
    return reasons ? `${message}: ${reasons}` : message
  }
  if (error instanceof Error) return error.message
  return String(error)
}

async function run(): Promise<void> {
  try {
    const inputs = {
      token: core.getInput('token'),
      repository: core.getInput('repository'),
      comment: core.getInput('comment')
    }
    core.debug(`Inputs: ${inspect(inputs)}`)

    const [owner, repo] = inputs.repository.split('/')
    core.debug(`Repo: ${inspect(repo)}`)

    const octokit = github.getOctokit(inputs.token)
    // If a proxy keeps hanging up, undici 6 reconnects without stopping, even
    // if the request is aborted. Only ending the process stops it. undici gives
    // up by itself on a connection that goes quiet for 5 minutes, so wait for
    // longer.
    octokit.hook.wrap('request', async (request, options) => {
      const timer = setTimeout(
        () => {
          core.setFailed(
            "No reply from the GitHub API in 10 minutes. If the runner uses a proxy, check its address, and that it isn't closing connections."
          )
          process.exit()
        },
        10 * 60 * 1000
      )
      try {
        return await request(options)
      } finally {
        clearTimeout(timer)
      }
    })
    // If the connection drops partway through a reply, Octokit returns the text
    // that it has, not an error.
    octokit.hook.after('request', ({data, url}, {method}) => {
      if (method === 'GET' && typeof data === 'string') {
        throw new Error(`Failed to read the reply from ${url}`)
      }
    })

    const {data: pulls} = await octokit.rest.pulls.list({
      owner: owner,
      repo: repo,
      state: 'open'
    })
    core.debug(`Pulls: ${inspect(pulls)}`)

    let closedCount = 0
    for (const pull of pulls) {
      if (pull.head.user && pull.head.user.login != owner) {
        if (inputs.comment && inputs.comment.length > 0) {
          core.info('Adding a comment before closing the pull request')
          await octokit.rest.issues.createComment({
            owner: owner,
            repo: repo,
            issue_number: pull.number,
            body: inputs.comment
          })
        }

        await octokit.rest.pulls.update({
          owner: owner,
          repo: repo,
          pull_number: pull.number,
          state: 'closed'
        })
        closedCount++
      }
    }
    if (closedCount > 0) {
      core.info(`Pull requests closed: ${closedCount}`)
    } else {
      core.info(`No pull requests from forks found.`)
    }
    core.setOutput('closed-count', closedCount)
  } catch (error) {
    core.debug(inspect(error))
    core.setFailed(getErrorMessage(error))
  }
}

run()
